'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Operational-fixes group: CONNECTIONS + SYNC
//
// Pins six confirmed defects:
//   PROV-3 (FIX 1): the connections view renders vm.captureNote when present.
//   PROV-1 (FIX 2): the Sync receipt surfaces result.warnings[].
//   SPS-1  (FIX 3): a synced-but-undated capture platform (null lastSyncedAt,
//                   rowCount > 0) shows a connected label, NOT "Never synced".
//   CONN-1 (FIX 4): a Facebook save (vm.platform=facebook) stores platform=facebook,
//                   driven through the renderer field-read path.
//   CONN-2 (FIX 5): the oauth_not_implemented notice drops the false
//                   "collected via Capture Sync" sentence.
//   SPS-2  (FIX 6): see tests/opfix-acc2-pitch-sync.test.js (mixed-format MAX).
//
// Conventions: ESM views/adapters loaded via dynamic import; pure HTML-string
// assertions; window/document stubbed at the global level before handlers run.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
// ── toast spy ────────────────────────────────────────────────────────────────
// The legacy `ctx.notice = { kind, text }` write channel migrated to direct
// core/toast.js showToast() calls; tests observe notifications through the
// __SA_TOAST_SPY__ test seam (see renderer/social/core/toast.js) instead of
// reading ctx.notice.
const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };
require('node:test').beforeEach(() => { _toasts.length = 0; });
const lastToast = () => (_toasts.length ? _toasts[_toasts.length - 1] : null);

const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CONN_VIEW = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'connections', 'view.js');
const CONN_ADAPTER = 'file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'connections-adapter.js');
const CONN_HANDLERS = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'connections', 'handlers.js');

// ── FIX 1 / PROV-3: captureNote rendered in the connections view ─────────────

// 2026-09-25 optimize-16 w1ai-b: a capture-collected row that still offers
// "Add key…" says the key is OPTIONAL (screens/connections/view.js
// _summaryFor, u12 fix round), so the sentence and the button agree.
test('PROV-3: connections view renders vm.captureNote on an API card', async () => {
  const { renderConnectionsView } = await import(CONN_VIEW);

  // Spotify API card NOT connected, but annotated with a captureNote (the
  // adapter sets this when capture-sync data exists for the same platform).
  const apiVM = {
    platform: 'spotify',
    accountId: 'app',
    displayName: 'Spotify',
    section: 'api',
    authModel: 'client_cred',
    captureKind: null,
    connected: false,
    expired: false,
    freshness: 'Not connected',
    lastError: null,
    scopes: [],
    prereqBlocked: false,
    prereqNote: '',
    rowCount: null,
    captureNote: 'Data collected via Capture Sync',
  };

  const html = renderConnectionsView({ apiVMs: [apiVM], captureVMs: [] });
  // 2026-09-24 optimize-16 Creds T: the captureNote flag now drives the row's
  // ONE plain sentence (adapter connectionRowSummary) instead of a stacked
  // "Data collected via Capture Sync" note line under a "Not connected" chip.
  assert.ok(
    html.includes('Collected by capture — a key is optional'),
    'a capture-collected API row says so in its one status sentence',
  );
  assert.ok(!html.includes('Not connected'), 'no contradictory "Not connected" beside it');
  // 2026-09-25 optimize-16 w1a: groups are Needs you / Working / Optional.
  assert.ok(html.includes('class="conn-subhead">Optional<'), 'the row sits in the "Optional" group');
});

test('PROV-3: end-to-end — loadConnectionsVM annotates a synced platform and the view shows it', async () => {
  // Stub window.api so loadConnectionsVM returns a Spotify API card (not
  // connected) AND a connected Spotify capture card → cross-link note.
  const prevWindow = globalThis.window;
  globalThis.window = {
    api: {
      connections: {
        list: async () => [{
          platform: 'spotify', accountId: 'app', connected: false,
          expiresAt: null, lastError: null, scopes: [], lastPolledAt: null,
        }],
      },
      v2: {
        sync: {
          load: async () => ({
            platforms: [{
              platformKey: 'spotify',
              lastSyncedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
              rowCount: 99, importCount: 2, status: 'synced',
            }],
            pitchPlatforms: [],
          }),
        },
      },
    },
  };
  try {
    const { loadConnectionsVM } = await import(CONN_ADAPTER);
    const { renderConnectionsView } = await import(CONN_VIEW);
    const vm = await loadConnectionsVM('acc-spotify');
    const spotifyApi = vm.apiVMs.find((v) => v.platform === 'spotify');
    assert.ok(spotifyApi, 'spotify API card must exist');
    assert.equal(spotifyApi.captureNote, 'Data collected via Capture Sync', 'adapter sets the note');

    const html = renderConnectionsView(vm);
    // 2026-09-24 optimize-16 Creds T: the note drives the row sentence now.
    assert.ok(html.includes('Collected by capture — a key is optional'), 'capture fact rendered in full view');
  } finally {
    globalThis.window = prevWindow;
  }
});

test('PROV-3: captureNote is XSS-escaped', async () => {
  const { renderConnectionsView } = await import(CONN_VIEW);
  const apiVM = {
    platform: 'spotify', accountId: 'app', displayName: 'Spotify', section: 'api',
    authModel: 'client_cred', captureKind: null, connected: false, expired: false,
    freshness: 'Not connected', lastError: null, scopes: [], prereqBlocked: false,
    prereqNote: '', rowCount: null, captureNote: '<script>alert(1)</script>',
  };
  const html = renderConnectionsView({ apiVMs: [apiVM], captureVMs: [] });
  assert.ok(!html.includes('<script>alert'), 'raw script must not appear');
  // 2026-09-24 optimize-16 Creds T: captureNote is a FLAG for the row sentence
  // now; its free text is never interpolated, so nothing of it reaches HTML.
  assert.ok(!html.includes('alert(1)'), 'captureNote text never reaches the markup');
  assert.ok(html.includes('Collected by capture — a key is optional'));
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

// ── FIX 3 / SPS-1: synced-but-undated capture platform ───────────────────────

test('SPS-1: submithub with rows but null lastSyncedAt shows a connected label, not "Never synced"', async () => {
  const { buildCaptureVMs } = await import(CONN_ADAPTER);

  // Mirror the real DB state (ACC-2): SubmitHub is synced with 70 rows, but its
  // date columns are non-ISO so the read model suppresses lastSyncedAt to null.
  const syncRaw = {
    platforms: [],
    pitchPlatforms: [{
      platformKey: 'submithub',
      lastSyncedAt: null,
      rowCount: 70,
      importCount: 70,
      status: 'synced',
    }],
  };

  const vms = buildCaptureVMs(syncRaw);
  const sh = vms.find((v) => v.platform === 'submithub');
  assert.ok(sh, 'submithub card present');
  assert.equal(sh.connected, true, 'submithub is connected');
  assert.notEqual(sh.freshness, 'Never synced', 'must NOT say "Never synced" while synced');
  assert.equal(sh.freshness, 'Synced via capture', 'shows connected-but-undated label');
});

test('SPS-1: a truly-never platform still shows "Never synced"', async () => {
  const { buildCaptureVMs } = await import(CONN_ADAPTER);
  const vms = buildCaptureVMs({ platforms: [], pitchPlatforms: [] });
  const groover = vms.find((v) => v.platform === 'groover');
  assert.equal(groover.connected, false);
  assert.equal(groover.freshness, 'Never synced', 'no rows → honest Never synced');
});

test('SPS-1: a synced platform WITH an ISO date still shows the relative label', async () => {
  const { buildCaptureVMs } = await import(CONN_ADAPTER);
  const syncRaw = {
    platforms: [],
    pitchPlatforms: [{
      platformKey: 'dailyplaylists',
      lastSyncedAt: new Date(Date.now() - 90 * 60_000).toISOString(),
      rowCount: 12, importCount: 12, status: 'synced',
    }],
  };
  const vms = buildCaptureVMs(syncRaw);
  const dp = vms.find((v) => v.platform === 'dailyplaylists');
  assert.ok(dp.freshness.startsWith('Synced via capture · '), `expected dated label, got: ${dp.freshness}`);
  assert.ok(dp.freshness.includes('ago'), 'dated label carries a relative time');
});

// ── FIX 5 / CONN-2: oauth_not_implemented notice copy ────────────────────────

test('CONN-2: oauth_not_implemented notice drops the false "Capture Sync" claim', async () => {
  const prevWindow = globalThis.window;
  globalThis.window = {
    api: {
      connections: {
        connect: async () => ({ error: 'oauth_not_implemented' }),
        list: async () => [],
      },
      v2: { sync: { load: async () => ({ platforms: [], pitchPlatforms: [] }) } },
    },
  };
  try {
    const { actions } = await import(CONN_HANDLERS);
    const ctx = { activeArtistId: 'acc-1', _render: () => {} };
    const target = { dataset: { platform: 'tiktok', accountId: 'app' } };
    await actions['connections-connect'](target, ctx);

    assert.ok(lastToast(), 'a notice must be set');
    assert.equal(lastToast().kind, 'info');
    assert.ok(
      !/Capture Sync/i.test(lastToast().text),
      `notice must not claim Capture Sync collection, got: ${lastToast().text}`,
    );
    assert.ok(/not available yet/i.test(lastToast().text), 'notice states the honest fact');
  } finally {
    globalThis.window = prevWindow;
  }
});

// ── FIX 4 / CONN-1: Facebook save stores platform=facebook (renderer-driven) ──

test('CONN-1: a Facebook save drives the field-read path and stores platform=facebook', async () => {
  // Stub a minimal DOM so handlers.js _readField can read the inputs the way it
  // does in the live renderer. The card carries data-platform="facebook"; the
  // save action must send that platform so the FB save is not mis-stored as IG.
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevCSS = globalThis.CSS;

  globalThis.CSS = { escape: (s) => String(s) };

  // Field values keyed by data-conn-field. No igUserId (the FB case that
  // previously defaulted to instagram via the heuristic).
  const fields = { assetId: '1112223334445556', igUserId: '', token: 'EAABsbCS1iHgBOopaque' };

  globalThis.document = {
    querySelector(sel) {
      // matches .conn-card[data-platform="facebook"][data-account-id="app"]
      if (sel.includes('facebook') && sel.includes('app')) {
        return {
          querySelector(fieldSel) {
            const m = fieldSel.match(/data-conn-field="([^"]+)"/);
            if (!m) return null;
            const name = m[1];
            return Object.prototype.hasOwnProperty.call(fields, name)
              ? { value: fields[name] }
              : null;
          },
        };
      }
      return null;
    },
  };

  // Capture the payload sent to metaSave, and route it through the REAL
  // handleMetaSave to prove the end-to-end platform decision.
  let sentPayload = null;
  const ipcHandlers = require('../electron/connections/ipc-handlers');
  const data = { meta: {} };
  const fakeStore = {
    getEntry: (ns, key) => (data[ns] && data[ns][key]) ? JSON.parse(JSON.stringify(data[ns][key])) : null,
    setEntry: async (ns, key, entry) => { if (!data[ns]) data[ns] = {}; data[ns][key] = JSON.parse(JSON.stringify(entry)); },
    listKeys: (ns) => Object.keys(data[ns] || {}),
    getNamespace: (ns) => JSON.parse(JSON.stringify(data[ns] || {})),
  };

  globalThis.window = {
    api: {
      connections: {
        metaSave: async (payload) => {
          sentPayload = payload;
          return ipcHandlers.handleMetaSave(fakeStore, payload);
        },
        list: async () => ipcHandlers.listAllStatuses(fakeStore),
      },
      v2: { sync: { load: async () => ({ platforms: [], pitchPlatforms: [] }) } },
    },
  };

  try {
    const { actions } = await import(CONN_HANDLERS);
    const ctx = { activeArtistId: 'acc-1', _render: () => {} };
    const target = { dataset: { platform: 'facebook', accountId: 'app' } };

    await actions['connections-meta-save'](target, ctx);

    // The renderer must have forwarded the card's platform.
    assert.ok(sentPayload, 'metaSave must be called');
    assert.equal(sentPayload.platform, 'facebook', 'card platform is forwarded to metaSave');
    assert.equal(sentPayload.assetId, fields.assetId, 'assetId read from the field');

    // And the real handler stored it as facebook (not instagram).
    const dto = await ipcHandlers.handleMetaSave(fakeStore, sentPayload);
    assert.equal(dto.platform, 'facebook', 'stored/derived platform is facebook');
    assert.equal(data.meta[fields.assetId].platform, 'facebook', 'persisted entry carries platform=facebook');
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.CSS = prevCSS;
  }
});

test('CONN-1: handleMetaSave still falls back to the heuristic without an explicit platform', async () => {
  const ipcHandlers = require('../electron/connections/ipc-handlers');
  const data = { meta: {} };
  const fakeStore = {
    getEntry: (ns, key) => (data[ns] && data[ns][key]) ? JSON.parse(JSON.stringify(data[ns][key])) : null,
    setEntry: async (ns, key, entry) => { if (!data[ns]) data[ns] = {}; data[ns][key] = JSON.parse(JSON.stringify(entry)); },
  };

  // No platform, has igUserId → instagram (heuristic preserved).
  const igDto = await ipcHandlers.handleMetaSave(fakeStore, {
    assetId: '17841400000000000', igUserId: '17841400000000000', token: 'opaqueIGtoken',
  });
  assert.equal(igDto.platform, 'instagram', 'igUserId heuristic still wins when no explicit platform');

  // No platform, pageId only → facebook (heuristic preserved).
  const fbDto = await ipcHandlers.handleMetaSave(fakeStore, {
    assetId: '99988877766', pageId: '99988877766', token: 'opaqueFBtoken',
  });
  assert.equal(fbDto.platform, 'facebook', 'pageId heuristic still produces facebook');
});
