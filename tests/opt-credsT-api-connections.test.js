'use strict';

// 2026-09-24 optimize-16 · Creds T — Settings › API connections recomposed as
// one compact row per service with ONE plain status sentence, credential forms
// collapsed behind a trailing button, "No setup needed" grouping, and the
// behaviour contract handlers.js depends on kept byte-for-byte.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = path.resolve(__dirname, '..', 'renderer', 'social');
const VIEW = 'file://' + path.join(R, 'screens', 'connections', 'view.js');
const ADAPTER = 'file://' + path.join(R, 'adapters', 'connections-adapter.js');
const SECTION = 'file://' + path.join(R, 'screens', 'settings', 'sections', 'api-connections.js');
const HANDLERS_SRC = fs.readFileSync(path.join(R, 'screens', 'connections', 'handlers.js'), 'utf8');
const SETTINGS_HANDLERS_SRC = fs.readFileSync(path.join(R, 'screens', 'settings', 'handlers.js'), 'utf8');

const H = 3600e3;

async function mods() {
  const view = await import(VIEW);
  const adapter = await import(ADAPTER);
  return { view, adapter };
}

// The owner's realistic mix: Spotify capture-only, SoundCloud CSV-only, Meta
// OAuth connected, TikTok key saved (connected), YouTube not set up — plus the
// keyless / frozen / Twitch pointer rows the catalogue always carries.
function mix(adapter) {
  const now = Date.now();
  const card = (dto, extra = {}) => Object.assign(adapter.dtoToCardVM(dto), extra);
  return [
    card({ platform: 'instagram', accountId: '17841', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: now - 3 * H },
      { tokenState: { state: 'connected', expiresAt: null, expiresInLabel: null, signalAt: null } }),
    card({ platform: 'facebook', accountId: '10240', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: now - 3 * H },
      { tokenState: { state: 'connected', expiresAt: null, expiresInLabel: null, signalAt: null } }),
    card({ platform: 'tiktok', accountId: 'openid-7x', connected: true, expiresAt: null, lastError: null, scopes: ['user.info.basic', 'user.info.stats', 'video.list'], lastPolledAt: now - 5 * H },
      { tiktokKeyState: { state: 'connected' } }),
    card({ platform: 'youtube', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }),
    card({ platform: 'twitch', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }),
    card({ platform: 'soundcloud', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }, { inCatalog: true }),
    card({ platform: 'spotify', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }, { captureNote: 'Data collected via Capture Sync' }),
    card({ platform: 'bluesky', accountId: 'public', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }),
    card({ platform: 'twitter', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }),
  ];
}

function rowOf(html, platform) {
  const start = html.indexOf(`class="conn-row conn-card" data-platform="${platform}"`);
  assert.ok(start > -1, `row for ${platform} must render`);
  const next = html.indexOf('class="conn-row conn-card"', start + 10);
  return html.slice(start, next > -1 ? next : undefined);
}

test('every service renders exactly one row with exactly one status sentence', async () => {
  const { view, adapter } = await mods();
  const apiVMs = mix(adapter);
  const html = view.renderConnectionsView({ apiVMs, apiCatalogueUnavailable: false }, {});
  // 2026-09-25 optimize-16 w1a: a paused service (X) folds into one muted
  // line at the foot, and Twitch is ONE row — its credentials row, drawn once
  // the settings bundle has answered (none here).
  for (const vm of apiVMs.filter((v) => v.platform !== 'twitter' && v.platform !== 'twitch')) {
    const n = html.split(`class="conn-row conn-card" data-platform="${vm.platform}"`).length - 1;
    assert.equal(n, 1, `${vm.platform}: one row`);
    const row = rowOf(html, vm.platform);
    assert.equal(row.split('class="conn-sum ').length - 1, 1, `${vm.platform}: one sentence`);
  }
  // The retired stacked-chip vocabulary is gone.
  for (const cls of ['conn-state', 'conn-row-tag', 'conn-row-dim', 'conn-row-capture-note']) {
    assert.ok(!html.includes(cls), `${cls} is retired`);
  }
});

test('the sentences answer "do I need to do anything?" for the realistic mix', async () => {
  const { view, adapter } = await mods();
  const html = view.renderConnectionsView({ apiVMs: mix(adapter) }, {});
  // 2026-09-25 optimize-16 w1a (fix round, audit settings-shell-api-connections-
  // contradictions (d)): a row that offers "Add key…" says the key is OPTIONAL
  // rather than "no key needed", so the sentence and the button agree.
  assert.match(rowOf(html, 'spotify'), /Collected by capture — a key is optional/);
  // 2026-09-25 optimize-16 w1a (DESIGN-1.6 §5.9): SoundCloud reads its public page.
  assert.match(rowOf(html, 'soundcloud'), /Public page — a key is optional/);
  assert.match(rowOf(html, 'instagram'), />Connected</);
  assert.match(rowOf(html, 'instagram'), /Last synced/);
  assert.match(rowOf(html, 'tiktok'), />Connected</);
  assert.match(rowOf(html, 'youtube'), /Not connected — sign in to collect automatically/);
  assert.match(rowOf(html, 'bluesky'), /Public API — no key needed/);
  assert.match(html, /class="conn-quiet">X \(Twitter\): Paused — nothing to set up</);
  // Honesty (e): a service that by design needs no key is never toned as a fault.
  for (const p of ['spotify', 'soundcloud']) {
    assert.match(rowOf(html, p), /conn-sum conn-sum-muted/, `${p}: muted, not red`);
    assert.ok(!/Not connected/.test(rowOf(html, p)), `${p}: never "Not connected"`);
  }
});

// 2026-09-25 optimize-16 w1a (audit settings-shell-api-connections-
// contradictions): grouped by what the owner must do — Needs you, Working,
// Optional — with the key rows folded under their service.
test('grouping: Needs you / Working / Optional, keys folded under their service', async () => {
  const { view, adapter } = await mods();
  const html = view.renderConnectionsView({ apiVMs: mix(adapter) }, { settings: {} });
  const working = html.indexOf('class="conn-subhead">Working<');
  const optional = html.indexOf('class="conn-subhead">Optional<');
  assert.ok(working > -1 && optional > working);
  for (const p of ['instagram', 'facebook', 'tiktok', 'bluesky']) {
    const i = html.indexOf(`data-platform="${p}"`);
    assert.ok(i > working && i < optional, `${p} is Working`);
  }
  for (const p of ['youtube', 'svc-twitch', 'soundcloud', 'spotify', 'svc-apify']) {
    assert.ok(html.indexOf(`data-platform="${p}"`) > optional, `${p} is Optional`);
  }
  // The Meta advanced token sits under Facebook; the YouTube key under YouTube.
  assert.ok(html.indexOf('data-platform="svc-meta"') > html.indexOf('data-platform="facebook"'));
  assert.ok(html.indexOf('data-platform="svc-meta"') < html.indexOf('data-platform="tiktok"'));
  assert.ok(html.indexOf('data-platform="svc-youtube"') > html.indexOf('data-platform="youtube"'));
  assert.ok(!html.includes('Set up under App services'), 'no pointer to a group that is gone');
  const titles = [...html.matchAll(/class="sg-sec-title" id="[^"]*">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(titles, ['Sign-ins and keys']);
});

test('forms are collapsed by default and open through the chassis disclosure', async () => {
  const { view, adapter } = await mods();
  const apiVMs = mix(adapter);
  const closed = view.renderConnectionsView({ apiVMs }, {});
  const panels = [...closed.matchAll(/<div class="conn-row-panel" id="[^"]*"( hidden)?>/g)];
  assert.ok(panels.length >= 6);
  assert.ok(panels.every((m) => m[1] === ' hidden'), 'every credential form is hidden at rest');
  assert.match(rowOf(closed, 'youtube'), /data-action="disc" data-id="api-youtube-app-off" aria-expanded="false"[^>]*>Set up…</);
  assert.match(rowOf(closed, 'instagram'), />Manage…</);
  assert.match(rowOf(closed, 'soundcloud'), />Add key…</);

  const open = view.renderConnectionsView({ apiVMs }, { settingsDisc: { 'api-soundcloud-app-off': true } });
  const sc = rowOf(open, 'soundcloud');
  assert.match(sc, /<div class="conn-row-panel" id="conn-p-soundcloud-app">/);
  assert.match(sc, /aria-expanded="true"/);
  assert.match(sc, /Stored in your Mac’s Keychain\./);
  // The disclosure id carries the connected bit, so a saved key closes its form.
  const saved = Object.assign({}, apiVMs.find((v) => v.platform === 'soundcloud'), { connected: true });
  const after = view.renderConnectionsView({ apiVMs: [saved] }, { settingsDisc: { 'api-soundcloud-app-off': true } });
  assert.match(after, /<div class="conn-row-panel" id="conn-p-soundcloud-app" hidden>/);
  assert.match(after, /Key saved/);
  assert.match(after, />Change key…</);
  assert.match(after, /data-action="connections-disconnect"[\s\S]*?>Remove key</);
  // The disclosure action is the Settings chassis' own, not a new one.
  assert.match(SETTINGS_HANDLERS_SRC, /\n {2}disc: async \(target, ctx, eventType\)/);
});

test('an in-flight OAuth flow forces its row open (waiting / page picker / error never hidden)', async () => {
  const { view, adapter } = await mods();
  const ig = adapter.dtoToCardVM({ platform: 'instagram', accountId: 'a1', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null });
  const html = view.renderConnectionsView({ apiVMs: [ig] }, {
    connectionsMetaOauth: { platform: 'instagram', accountId: 'a1', flowId: 'f', pages: [{ pageId: 'p1', name: 'Page <b>', hasIg: false }] },
  });
  assert.match(html, /<div class="conn-row-panel" id="conn-p-instagram-a1">/);
  assert.match(html, /data-action="connections-meta-oauth-save"/);
  assert.match(html, /Page &lt;b&gt;/);
  const tt = adapter.dtoToCardVM({ platform: 'tiktok', accountId: 'o1', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null });
  const t = view.renderConnectionsView({ apiVMs: [tt] }, { connectionsTiktokOauth: { accountId: 'o1', loading: true } });
  assert.match(t, /<div class="conn-row-panel" id="conn-p-tiktok-o1">/);
  assert.match(t, /data-action="connections-tiktok-oauth-cancel"/);
});

test('every data-action and field handlers.js reads is present (collapsed AND opened)', async () => {
  const { view, adapter } = await mods();
  const apiVMs = mix(adapter).concat([
    adapter.dtoToCardVM({ platform: 'instagram_2', accountId: 'b2', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }),
  ]);
  // A meta System-User paste row, and an expiring Meta token.
  apiVMs.push(Object.assign(adapter.dtoToCardVM({ platform: 'facebook_2', accountId: 'c3', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }),
    { authModel: 'meta', tokenState: { state: 'expiring', expiresInLabel: 'in 3 days' } }));
  const ctxs = [{}, { settingsDisc: Object.fromEntries(apiVMs.map((v) => [`api-${v.platform}-${v.accountId}-${v.connected ? 'on' : 'off'}`, true])) }];
  for (const ctx of ctxs) {
    const html = view.renderConnectionsView({ apiVMs }, ctx);
    for (const action of [
      'connections-meta-oauth-start', 'connections-client-save', 'connections-tiktok-oauth-start',
      'connections-connect', 'connections-disconnect', 'connections-meta-save',
    ]) {
      assert.ok(html.includes(`data-action="${action}"`), `${action} present`);
      assert.ok(HANDLERS_SRC.includes(`'${action}'`), `${action} is a real handler`);
    }
    for (const field of ['clientId', 'clientSecret', 'fixedPort', 'assetId', 'igUserId', 'token']) {
      assert.ok(html.includes(`data-conn-field="${field}"`), `data-conn-field=${field} present`);
    }
    for (const id of ['meta-oauth-appid-instagram-17841', 'meta-oauth-secret-instagram-17841',
      'tt-oauth-cid-openid-7x', 'tt-oauth-cs-openid-7x', 'tt-oauth-port-openid-7x',
      'cred-cid-soundcloud', 'cred-cs-soundcloud', 'meta-token-facebook_2-c3']) {
      assert.ok(html.includes(`id="${id}"`), `input id ${id} present`);
    }
    // handlers.js locates fields by the card wrapper: every field sits inside
    // a `.conn-card` carrying data-platform + data-account-id.
    assert.match(html, /class="conn-row conn-card" data-platform="tiktok" data-account-id="openid-7x"/);
    // TikTok's credential save stays canonical 'tiktok'.
    assert.match(html, /data-action="connections-client-save"\s+data-platform="tiktok"/);
    // The expiring card stays ON the row with its Reconnect action.
    assert.match(html, /conn-row-note">\s*<div class="conn-token-card conn-token-expiring">[\s\S]*?data-action="connections-meta-oauth-start"/);
  }
});

test('secrets are never rendered: no value on secret inputs, only the stored suffix', async () => {
  const { view, adapter } = await mods();
  const apiVMs = mix(adapter).map((v) => Object.assign(v, { clientSecret: 'SHHH-API-SECRET', token: 'EAABsecretTokenValue123' }));
  const settings = {
    hasApifyToken: true, apifyTokenSuffix: 'cd34', apifyToken: 'RAW-APIFY-SECRET-VALUE',
    hasTwitchClientSecret: true, twitchClientSecretSuffix: 'wx99', twitchClientSecret: 'RAW-TWITCH-SECRET',
  };
  for (const expanded of [null, 'apify', 'twitch', 'meta']) {
    const html = view.renderConnectionsView({ apiVMs }, {
      settings, sheets: {}, integrationsExpanded: expanded,
      settingsDisc: { 'api-soundcloud-app-off': true, 'api-instagram-17841-on': true },
    });
    for (const s of ['SHHH-API-SECRET', 'EAABsecretTokenValue123', 'RAW-APIFY-SECRET-VALUE', 'RAW-TWITCH-SECRET']) {
      assert.ok(!html.includes(s), `secret ${s} never reaches markup`);
    }
    for (const m of html.matchAll(/<input[^>]*type="password"[^>]*>/g)) {
      assert.ok(!/\svalue=/.test(m[0]), 'a secret input is never pre-filled');
      assert.ok(!/conn-field-input(?!\s*conn-field-secret)/.test(m[0]) || /conn-field-secret/.test(m[0]));
    }
    assert.match(html, /Key saved · ends in <span class="key-suffix">••••cd34<\/span>/);
    assert.match(html, /Client secret saved · ends in <span class="key-suffix">••••wx99<\/span>/);
  }
  // No token-ish placeholder literal survives (the old "EAABsbCS1iHgBO…").
  assert.ok(!/EAAB/.test(fs.readFileSync(path.join(R, 'screens', 'connections', 'view.js'), 'utf8').split('THE CAPTURE-SURFACE BOARD')[0]));
});

test('every VM string is escaped (hostile platform, account, name, freshness, notes, errors, suffix)', async () => {
  const { view } = await mods();
  const X = '"><img src=x onerror=alert(1)>';
  const hostile = [
    { platform: 'instagram', accountId: X, displayName: X, section: 'api', authModel: 'meta_oauth', connected: true, expired: false,
      freshness: `Last synced ${X} ago`, lastError: X, scopes: [], prereqNote: X, rowCount: null,
      tokenState: { state: 'expiring', expiresInLabel: X } },
    { platform: 'twitter', accountId: 'app', displayName: X, section: 'api', authModel: 'frozen', connected: false,
      freshness: '', lastError: null, scopes: [], prereqNote: X, rowCount: null },
    { platform: 'soundcloud', accountId: X, displayName: X, section: 'api', authModel: 'client_cred', connected: false,
      freshness: X, lastError: null, scopes: [], prereqNote: '', inCatalog: true, rowCount: null },
    { platform: 'youtube', accountId: 'app', displayName: X, section: 'api', authModel: 'loopback', connected: false,
      freshness: X, lastError: null, scopes: [], prereqNote: '', inCatalog: true, rowCount: null },
  ];
  const html = view.renderConnectionsView({ apiVMs: hostile }, {
    settings: { hasApifyToken: true, apifyTokenSuffix: X },
    sheets: { config: { spreadsheetId: X }, connection: { ok: false, error: X } },
    settingsDisc: Object.fromEntries(hostile.map((v) => [`api-${v.platform}-${v.accountId}-${v.connected ? 'on' : 'off'}`, true])),
  });
  assert.ok(!html.includes('<img src=x'), 'no raw injected element');
  assert.ok(!/\sonerror=/.test(html.replace(/&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/g, '')), 'no live on* attribute');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'escaped form present');
});

test('the adapter summary never claims more than the VM carries', async () => {
  const { adapter } = await mods();
  const S = adapter.connectionRowSummary;
  // A connected app credential: "Key saved" — no invented suffix (the DTO has none).
  const cc = S({ platform: 'spotify', authModel: 'client_cred', section: 'api', connected: true, freshness: 'Connected' });
  assert.equal(cc.sentence, 'Key saved');
  assert.equal(cc.detail, '');
  assert.equal(cc.verb, 'Change key…');
  // A disconnected row with an error asks for a reconnect, toned warn not bad.
  const err = S({ platform: 'youtube', authModel: 'loopback', section: 'api', connected: false, lastError: 'x' });
  assert.equal(err.tone, 'warn');
  // Revoked Meta access is the one bad tone.
  assert.equal(S({ platform: 'instagram', authModel: 'meta_oauth', section: 'api', connected: true, tokenState: { state: 'revoked' } }).tone, 'bad');
  // Throttled is never an error.
  assert.notEqual(S({ platform: 'facebook', authModel: 'meta_oauth', section: 'api', connected: true, tokenState: { state: 'throttled' } }).tone, 'bad');
  // CSV-only without catalog data does not claim an import happened.
  assert.equal(S({ platform: 'soundcloud', authModel: 'client_cred', section: 'api', connected: false }).sentence, 'CSV import only — no key needed');
  assert.equal(S({ platform: 'soundcloud_2', authModel: 'client_cred', section: 'api', connected: false, inCatalog: true }).sentence, 'Imported from CSV — no key needed');
  // "Never synced" is not a freshness fact.
  assert.equal(S({ platform: 'instagram', authModel: 'meta_oauth', section: 'api', connected: true, freshness: 'Never synced' }).detail, '');
});

test('the section head drops the uppercase mono stamp and speaks plainly', async () => {
  const section = await import(SECTION);
  const html = section.renderApiConnectionsSection({ connections: null }, { settings: {} });
  assert.ok(!/TOKENS NEVER LEAVE THIS DEVICE/.test(html));
  assert.ok(!/OS keychain|settings\.json/.test(html));
  // 2026-09-25 optimize-16 w1a: the page head (Connections & keys) is the
  // page's; this part draws only its own typed-absent state.
  assert.match(html, /did not answer/);
});

test('CSS: secrets use the standard input face and the hidden panel really hides', () => {
  const css = fs.readFileSync(path.join(R, 'styles', '20-connections.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const secret = css.match(/\.conn-field-input\.conn-field-secret\s*\{([^}]*)\}/);
  assert.ok(secret, 'secret rule exists');
  assert.ok(!/font-mono/.test(secret[1]), 'no mono on secret fields');
  assert.match(secret[1], /letter-spacing:\s*normal/);
  assert.match(css, /\.conn-row-panel\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  assert.ok(!/\.conn-row-dim\b/.test(css), 'no glyph dimming rule');
});
