'use strict';

// opt-w1a-u12-settings-fixround — optimize-16 wave 1a, unit 1.2, verifier fix
// round (2026-09-25). DESIGN-1.6 §5.9:
//   · theme tiles: a radiogroup with arrow keys and one tab stop;
//   · a failed read shows "Couldn't read this setting · Retry", never a default,
//     and a live switch never silently disappears;
//   · Connections & keys: the account named, and no "no key needed" beside an
//     "Add key…" button;
//   · "This Mac's part in collection": every row read live (no fixed claims,
//     no uppercase diagram);
//   · every group states its scope; Chart colours in one spelling, spec order;
//   · Data & backups carries the export folder;
//   · every settings deep link in the renderer resolves (one known exception,
//     reported for retargeting).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = path.join(ROOT, 'renderer', 'social');
const url = (rel) => 'file://' + path.join(R, rel);
const read = (rel) => fs.readFileSync(path.join(R, rel), 'utf8');

{
  const m = {};
  globalThis.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null),
    setItem: (k, v) => { m[k] = String(v); },
    removeItem: (k) => { delete m[k]; },
  };
}

const SETTINGS = {
  checkForUpdates: true, notificationsEnabled: false, menuBarEnabled: true,
  autoScrapeEnabled: false, autoScrapeHour: 11, scrapingFrequency: 'daily',
  scrapingAlertDrop: true, scrapingPreferExact: false, sheetsAutoSyncEnabled: false,
  creativeAnalysisEnabled: false, creativeAnalysisAutoQueue: false,
};
function ctxOf(over = {}) {
  return {
    settingsDisc: {},
    settings: SETTINGS,
    workspace: { artists: [{ id: 'a1', name: 'Elias Thorne', platformCount: 12 }], role: 'admin' },
    activeArtistId: 'a1',
    automatedScrapingEnabled: true,
    sheets: { config: { spreadsheetId: '' } },
    appVersion: '1.6.0',
    organization: { name: 'Org', avatarPath: null, accent: null },
    ...over,
  };
}
const VM = { settings: SETTINGS, role: 'admin', collector: { sessions: [], brokenCount: 0 } };
const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

let view; let handlers;
test.before(async () => {
  await import(url('screens/settings/index.js'));
  view = await import(url('screens/settings/view.js'));
  handlers = await import(url('screens/settings/handlers.js'));
});
const render = (id, ctx = ctxOf(), vm = VM) => view.renderSettingsChassis(vm, { settingsSectionId: id, ...ctx });

// ── Theme tiles: arrow keys, one tab stop ────────────────────────────────────

test('nextRadioIndex: arrows wrap, Home/End jump, other keys are not ours', () => {
  const n = handlers.nextRadioIndex;
  assert.equal(n('ArrowRight', 0, 4), 1);
  assert.equal(n('ArrowDown', 3, 4), 0, 'wraps forward');
  assert.equal(n('ArrowLeft', 0, 4), 3, 'wraps back');
  assert.equal(n('ArrowUp', 2, 4), 1);
  assert.equal(n('Home', 2, 4), 0);
  assert.equal(n('End', 0, 4), 3);
  assert.equal(n('Tab', 0, 4), -1);
  assert.equal(n('Enter', 0, 4), -1, 'Return/Space choose natively');
  assert.equal(n('ArrowRight', 0, 0), -1);
});

function fakeTiles(values, checked) {
  const doc = { activeElement: null };
  const group = { querySelectorAll: () => tiles };
  const tiles = values.map((v) => {
    const el = {
      dataset: { value: v },
      tabIndex: v === checked ? 0 : -1,
      clicked: 0,
      ownerDocument: doc,
      getAttribute: (a) => (a === 'aria-checked' ? String(v === checked) : null),
      // A selector list (1.9 D: '.sn-themes …, .apm-gts …') matches if any part does.
      closest: (sel) => {
        const parts = sel.split(',').map((s) => s.trim());
        if (parts.includes('.sn-themes')) return group;
        return parts.includes('.sn-themes [role="radio"]') ? el : null;
      },
      focus() { doc.activeElement = el; },
      click() { el.clicked += 1; },
    };
    return el;
  });
  doc.querySelectorAll = () => tiles;
  return { doc, tiles };
}

test('the keydown moves the one tab stop, focuses and chooses the next tile', () => {
  const { tiles } = fakeTiles(['light', 'dark', 'midnight', 'system'], 'dark');
  let prevented = false;
  const handled = handlers.onSettingsKeydown({ key: 'ArrowRight', target: tiles[1], preventDefault: () => { prevented = true; } });
  assert.equal(handled, true);
  assert.equal(prevented, true, 'the page does not scroll');
  assert.deepEqual(tiles.map((t) => t.tabIndex), [-1, -1, 0, -1], 'one tab stop, on the new tile');
  assert.equal(tiles[2].ownerDocument.activeElement, tiles[2], 'focus follows');
  assert.equal(tiles[2].clicked, 1, 'moving chooses, through the tile’s own ap-theme click');
  assert.equal(handlers.onSettingsKeydown({ key: 'x', target: tiles[2], preventDefault() {} }), false);
  assert.equal(handlers.onSettingsKeydown({ key: 'ArrowRight', target: { closest: () => null } }), false,
    'a keystroke anywhere else is not touched');
});

test('the keydown is installed once, at the document, by the settings handlers module', () => {
  const src = read('screens/settings/handlers.js');
  assert.match(src, /doc\.addEventListener\('keydown', onSettingsKeydown\)/);
  assert.match(src, /if \(typeof document !== 'undefined'\) installSettingsKeys\(document\);/);
  const added = [];
  const doc = { addEventListener: (t, f) => added.push([t, f]) };
  handlers.installSettingsKeys(doc);
  handlers.installSettingsKeys(doc);
  assert.equal(added.length, 1, 'idempotent');
});

// ── Failed reads: "Couldn't read this setting · Retry" ───────────────────────

test('a failed settings read keeps every live row, each with Retry, never a default', () => {
  const failed = ctxOf({ settings: {} });
  const failedVM = { role: 'admin', settings: null };
  const alerts = render('alerts', failed, failedVM);
  for (const id of ['ab-notify', 'cn-alert-drop', 'al-insights']) {
    const at = alerts.indexOf(`data-row="${id}"`);
    assert.ok(at > 0, `${id} is still on Alerts & insights`);
    const rowHtml = alerts.slice(at, alerts.indexOf('</div></div>', at) + 12);
    assert.match(text(rowHtml), /Couldn’t read this setting · Retry/, `${id} says so, with Retry`);
    assert.match(rowHtml, /data-action="sn-retry-read"/);
    assert.doesNotMatch(rowHtml, /role="switch"/, `${id} draws no switch it can’t vouch for`);
  }
  const general = render('general', failed, failedVM);
  for (const id of ['ab-menubar', 'ab-updates']) {
    assert.match(general, new RegExp(`data-row="${id}"[\\s\\S]*?sn-retry-read`), `${id} offers Retry`);
  }
  assert.doesNotMatch(text(alerts + general), /Leave Settings and come back/);
});

test('Retry drops the cached settings read and re-runs the loaders', async () => {
  const retry = handlers.routeActions['sn-retry-read'];
  assert.equal(typeof retry, 'function');
  const ctx = { settings: {}, _rerenderWithLoad: async () => { ctx.reloaded = ctx.settings; } };
  await retry({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.reloaded, null, 'the stale {} is dropped before the reload, so the route loader re-reads');
  const { getRegisteredAction } = await import(url('core/events.js'));
  assert.ok(getRegisteredAction('sn-retry-read', 'settings'), 'registered on the settings route');
});

// ── Connections & keys ───────────────────────────────────────────────────────

const card = (o) => ({
  accountId: 'x', section: 'api', expired: false, freshness: '', lastError: null, scopes: [],
  prereqBlocked: false, prereqNote: '', rowCount: null, ...o,
});
const API_VMS = [
  card({ platform: 'instagram', displayName: 'Instagram', authModel: 'meta_oauth', connected: true, tokenState: { state: 'connected' } }),
  card({ platform: 'instagram_2', displayName: 'Instagram', authModel: 'meta_oauth', connected: false }),
  card({ platform: 'tiktok_2', displayName: 'TikTok', authModel: 'tiktok_oauth', connected: false }),
  card({ platform: 'youtube_2', displayName: 'YouTube', authModel: 'loopback', connected: false }),
  card({ platform: 'soundcloud', displayName: 'SoundCloud', authModel: 'client_cred', connected: false }),
  card({ platform: 'spotify', displayName: 'Spotify', authModel: 'client_cred', connected: false, captureNote: 'Data collected via Capture Sync' }),
  card({ platform: 'bluesky', displayName: 'Bluesky', authModel: 'keyless', connected: true }),
];
const HANDLES = {
  instagram: 'eliasthornemusic', instagram_2: 'themrsynthman', tiktok_2: 'mrsynthman',
  spotify: 'Elias Thorne III', youtubemusic: 'music.youtube.com/channel/UC0UonqKOEZ_ctegvDces44J?si=R4',
};

test('accountNameFor: handles, display names, never a URL or an opaque id', async () => {
  const { accountNameFor } = await import(url('screens/connections/view.js'));
  assert.equal(accountNameFor('instagram_2', HANDLES), '@themrsynthman');
  assert.equal(accountNameFor('spotify', HANDLES), 'Elias Thorne III');
  assert.equal(accountNameFor('youtubemusic', HANDLES), null);
  assert.equal(accountNameFor('spotify', { spotify: 'dlcBTt8hKFL2r8D17YJlBf' }), null);
  assert.equal(accountNameFor('facebook', { facebook: '1024000000' }), null);
  assert.equal(accountNameFor('youtube_2', null), null);
});

test('every service row names its account; a second account with no name still says which one', () => {
  const html = render('connections-keys', ctxOf(), { ...VM, connections: { apiVMs: API_VMS }, accountHandles: HANDLES });
  const t = text(html);
  assert.match(t, /Instagram · @eliasthornemusic/);
  assert.match(t, /Instagram · @themrsynthman/);
  assert.match(t, /TikTok · @mrsynthman/);
  assert.match(t, /YouTube · account 2/, 'no name on record: the fallback still distinguishes it');
});

test('no row says "no key needed" beside an "Add key…" button', () => {
  const html = render('connections-keys', ctxOf(), { ...VM, connections: { apiVMs: API_VMS }, accountHandles: HANDLES });
  const rows = html.split('<div class="conn-row conn-card"').slice(1);
  assert.ok(rows.length >= 5);
  for (const r of rows) {
    const t = text(r);
    if (/Add key…|Set up…|Change key…/.test(t)) {
      assert.doesNotMatch(t, /no key needed/, `a row offering a key does not also say none is needed: ${t.slice(0, 80)}`);
    }
  }
  assert.match(text(html), /SoundCloud · .*?Public page — a key is optional|SoundCloud Public page — a key is optional/);
});

// ── This Mac's part in collection: read live, or not drawn ───────────────────

test('the collection role panel states nothing a read did not report', async () => {
  const col = await import(url('screens/settings/sections/collector.js'));
  const src = read('screens/settings/sections/collector.js');
  assert.doesNotMatch(src, /<svg class="sn-nodemap"|RECEIVES · FOR-ARTISTS|COLLECTOR · SOCIAL CAPTURE/);
  assert.doesNotMatch(src, /val: 'for-Artists portals'/, 'the fixed "This Mac captures" value is gone');
  assert.doesNotMatch(src, /captures only the human-driven for-Artists portals/);

  // Nothing read → each read-backed row says so, with Retry.
  const unread = col.renderCollectionRolePanel({ discOpen: false });
  assert.match(unread, /data-row="cn-connected"[\s\S]*?sn-retry-read/);
  assert.match(unread, /data-row="cn-designated"[\s\S]*?sn-retry-read/);

  // Read → the connected services, from the same page's read.
  const read1 = col.renderCollectionRolePanel({
    connections: { apiVMs: API_VMS }, identity: { available: true, enabled: true, signedIn: true, established: true, isWriter: true },
  });
  assert.match(text(read1), /Connected on this Mac 2 services Instagram, Bluesky\./);
  assert.match(text(read1), /Owner’s Mac This Mac/); // r18-writing: glossary word (was "Designated collector")

  const pull = col.designatedCollectorRow({ available: true, enabled: true, signedIn: true, established: true, isWriter: false, adminWriterDeviceId: 'd2' });
  assert.match(text(pull), /Another Mac/);
  assert.match(text(col.designatedCollectorRow({ available: true, enabled: true, signedIn: false })), /Not in a team/);
  assert.match(text(col.designatedCollectorRow({ available: true, enabled: false })), /Team sync is off/);
  assert.match(col.designatedCollectorRow({ available: true, loadError: { code: 'X' } }), /sn-retry-read/);

  // A reader Mac gets no capture door and no portals row.
  const reader = col.renderCollectionRolePanel({ writer: false, connections: { apiVMs: [] } });
  assert.doesNotMatch(reader, /data-row="cn-capture-surface"|data-row="cn-portals-row"/);
  assert.match(text(reader), /Connected on this Mac None yet/);
});

test('with Automatic collection off, the saved schedule is still stated', () => {
  const html = render('connections-keys', ctxOf({ settings: { ...SETTINGS, autoScrapeEnabled: false } }));
  const at = html.indexOf('data-row="cn-auto"');
  const rowText = text(html.slice(at, html.indexOf('</div></div>', at)));
  assert.match(rowText, /When you turn it on, it runs every day at 11:00\./);
  assert.doesNotMatch(html, /data-row="cn-hour"/, 'the dependent rows are not drawn while it is off');
  const src = read('screens/settings/sections/collector.js');
  assert.doesNotMatch(src, /WITH ITS STORED VALUE STATED/, 'the header no longer promises a — row per dependent');
});

// ── Scope on every group; one spelling; spec order ──────────────────────────

test('every group on every page states its scope, Advanced groups and the evidence panel included', () => {
  const allOpen = { 'adv-materials': true, 'adv-accuracy': true, 'adv-build': true, 'adv-sync': true, 'adv-engine': true, 'adv-census': true };
  for (const id of ['general', 'connections-keys', 'artists', 'team', 'alerts', 'data', 'advanced']) {
    const html = render(id, ctxOf({ settingsDisc: allOpen }));
    const panels = html.split('<section class="sn-panel"').slice(1);
    // A group states its scope itself, or the page head chips the shared Mac-only scope once.
    const headChips = /sn-head">.*?sn-pscope">Saved on this Mac only</.test(html.slice(0, html.indexOf('<section')));
    const bare = panels.filter((p) => !headChips && !/class="sn-pscope/.test(p.slice(0, p.indexOf('</h2>') + 900)))
      .map((p) => (/data-panel="([^"]+)"/.exec(p) || [])[1]);
    assert.deepEqual(bare, [], `${id}: every group has a scope line`);
  }
  const adv = render('advanced', ctxOf({ settingsDisc: allOpen }));
  for (const pid of ['adv-build', 'adv-engine', 'sy-evidence-panel']) {
    const at = adv.indexOf(`data-panel="${pid}"`);
    assert.ok(at > 0, pid);
    assert.match(adv.slice(at, at + 900), /class="sn-pscope">Nothing to set here</, `${pid} says there is nothing to set`);
  }
});

test('Chart colours: Standard, Vivid, Colour-blind safe — and one spelling of colour on General', () => {
  const html = render('general');
  const at = html.indexOf('data-row="ap-palette"');
  const seg = html.slice(at, html.indexOf('</div></div>', at));
  const labels = [...seg.matchAll(/data-value="([a-z]+)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(labels, [['default', 'Standard'], ['vivid', 'Vivid'], ['colorblind', 'Colour-blind safe']]);
  assert.doesNotMatch(text(html), /\bcolor\b|Colorblind/i, 'no American spelling in the visible copy');
});

// ── Data & backups ───────────────────────────────────────────────────────────

test('Data & backups states the export folder in words and draws no fake picker', () => {
  const html = render('data');
  const at = html.indexOf('data-row="da-export-folder"');
  assert.ok(at > 0, 'the export folder has a row');
  const r = html.slice(at, html.indexOf('</div></div>', at));
  assert.match(text(r), /Export folder Chosen each time/);
  assert.doesNotMatch(r, /data-action=/);
});

// ── Deep links ───────────────────────────────────────────────────────────────

test('every settings deep link in the renderer resolves', async () => {
  const rail = await import(url('screens/settings/rail.js'));
  // 2026-09-25 optimize-16 w1ai-b: capture-actions.js "runbooks" now targets
  // the Connections ROUTE (three suites pin that Connections is not a Settings
  // section), so the one allow-listed exception is gone. Any unresolved link
  // fails here.
  const KNOWN = new Set();
  const found = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) {
        // Comments are prose about links, not links.
        const src = fs.readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ')
          .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
        const rel = path.relative(R, p);
        for (const m of src.matchAll(/route: 'settings', section: '([a-z-]+)'/g)) found.push([rel, m[1]]);
        for (const m of src.matchAll(/data-route="settings" data-section="([a-z-]+)"/g)) found.push([rel, m[1]]);
      }
    }
  };
  walk(R);
  assert.ok(found.length >= 3, 'the scan sees the known deep links');
  const bad = found.filter(([rel, id]) => !rail.resolveSettingsSection(id) && !KNOWN.has(`${rel}:${id}`));
  assert.deepEqual(bad, []);
});
