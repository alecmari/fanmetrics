'use strict';

// PLAN-SYNC-1.7 U9 (2026-09-30): reader mode — the edition-sync adapter, the
// freshness strip's honest states, read-only gating of owner-data writes, the
// reader relabel, the Status / Welcome / Settings sync rows, and the Join
// frame's compact illustration band.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const R = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const actionsIn = (html) => [...String(html).matchAll(/data-action="([a-z0-9-]+)"/g)].map((m) => m[1]);

const NOW = Date.parse('2026-09-30T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

function readerStatus({ asOf = { spotify: ago(2 * DAY), tiktok: ago(DAY) }, heartbeat = 'ok', recError = null, partError = null, writerLabel = 'Alec', applied = true } = {}) {
  const partitions = {
    org: applied ? { localPartition: 'org', appliedSeq: 3, sizeBytes: 2048, asOf: {}, appliedAt: ago(10 * MIN), writerDeviceId: 'dev-w', lastCheckAt: ago(5 * MIN), lastError: null } : {},
    'artist:srv-1': applied
      ? { localPartition: 'artist:acc-1', artistId: 'srv-1', appliedSeq: 9, sizeBytes: 3 * 1024 * 1024, asOf, appliedAt: ago(10 * MIN), writerDeviceId: 'dev-w', lastCheckAt: ago(5 * MIN), lastError: partError }
      : { lastCheckAt: ago(5 * MIN), lastError: partError },
  };
  return {
    role: 'reader',
    writerLabel,
    publisher: { state: 'idle', lastPublishAt: null, lastResult: null, lastError: null, partitions: {}, pending: [] },
    receiver: { cursor: null, lastCheckAt: ago(5 * MIN), lastError: recError, partitions },
    heartbeat: { state: heartbeat, at: ago(MIN), lastOkAt: ago(MIN), code: null, evidenceWriter: false, beats: 2 },
  };
}

function writerStatus() {
  return {
    role: 'writer',
    publisher: { state: 'idle', lastPublishAt: ago(30 * MIN), lastResult: { status: 'ok' }, lastError: null,
      partitions: { org: { seq: 3, sizeBytes: 1000, committedAt: ago(30 * MIN) }, 'artist:acc-1': { seq: 9, sizeBytes: 5000, committedAt: ago(30 * MIN) } },
      pending: [] },
    receiver: { cursor: null, lastCheckAt: null, lastError: null, partitions: {} },
    heartbeat: { state: 'ok', at: ago(MIN), lastOkAt: ago(MIN), code: null, evidenceWriter: true, beats: 1 },
  };
}

// ── adapter shape ────────────────────────────────────────────────────────────

test('adapter: an ABSENT bridge is "sync off", never an error', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  assert.equal(await A.loadEditionStatus({}), null);
  assert.equal(await A.loadEditionStatus({ sync: {} }), null);
  assert.equal(await A.loadEditionStatus({ sync: { editionStatus: () => { throw new Error('x'); } } }), null);
  assert.equal(A.editionBridgeAvailable({ sync: {} }), false);
  assert.deepEqual(await A.checkEditionNow({}), { ok: false, status: 'unavailable' });
  assert.deepEqual(await A.publishEditionNow({ sync: {} }), { ok: false, status: 'unavailable' });
  assert.equal(typeof A.onEditionChanged(() => {}, {}), 'function');
  assert.deepEqual(A.deriveFreshness(null), { show: false });
});

test('adapter: service.status() verbatim normalizes; envelopes are tolerated', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const api = { sync: { editionStatus: async () => ({ ok: true, status: readerStatus() }) } };
  const st = await A.loadEditionStatus(api);
  assert.equal(st.role, 'reader');
  assert.equal(A.editionRoleOf(st), 'reader');
  assert.equal(st.receiver.partitions['artist:srv-1'].appliedSeq, 9);
  assert.equal(st.heartbeat.state, 'ok');
  assert.equal(A.editionRoleOf(A.normalizeEditionStatus({ role: 'off' })), 'off');
  assert.equal(A.normalizeEditionStatus({ nonsense: 1 }), null);
  let checked = 0;
  const r = await A.checkEditionNow({ sync: { checkNow: async () => { checked += 1; return { status: 'ok' }; } } });
  assert.equal(checked, 1); assert.equal(r.ok, true);
});

test('adapter: writer label comes from the roster/device label, falls back to "the owner’s Mac", never "this Mac"', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  assert.equal(A.writerLabelOf(readerStatus()), 'Alec');
  assert.equal(A.writerLabelOf(readerStatus({ writerLabel: null })), 'the owner’s Mac');
  assert.equal(A.writerLabelOf(readerStatus({ writerLabel: 'This Mac' })), 'the owner’s Mac');
  const s = readerStatus({ writerLabel: null }); s.deviceLabels = { 'dev-w': 'Alec’s MacBook' };
  assert.equal(A.writerLabelOf(s), 'Alec’s MacBook');
});

// ── the freshness strip's honest states ─────────────────────────────────────

test('strip: ok — time is the newest manifest as_of (never the download time), checked N min ago, per-source ⓘ', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const S = await import(R('components/freshness-strip.js'));
  const st = readerStatus();
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'ok');
  assert.equal(f.figure, A.fmtCaptureTime(ago(DAY)), 'newest as_of (tiktok, 1 d ago), not appliedAt (10 minutes ago)');
  assert.notEqual(f.figure, A.fmtCaptureTime(ago(10 * MIN)));
  assert.equal(f.lead, 'As of Alec’s capture');
  assert.equal(f.tail, 'checked 5 minutes ago');
  assert.deepEqual(f.sources.map((s) => s.label), ['TikTok', 'Spotify']);
  const html = S.renderFreshnessStrip(f);
  assert.match(html, /class="fstrip"/);
  assert.match(html, /data-state="ok"/);
  assert.match(html, /As of Alec’s capture/);
  assert.match(html, /class="fk-tip"/);
  assert.match(html, /TikTok /);
});

test('strip: the honest states each render one line', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const S = await import(R('components/freshness-strip.js'));
  const cases = [
    [readerStatus({ asOf: { spotify: ago(10 * DAY) } }), 'stale', /No new data from Alec since /, 'warn'],
    [readerStatus({ partError: { code: 'E_EDITION_COMPAT', message: 'Update Fanmetrics to see newer data' } }), 'compat', /Update Fanmetrics to see data newer than /, 'warn'],
    [readerStatus({ partError: { code: 'E_EDITION_COMPAT', message: 'The publishing Mac needs updating before this data can be shown' } }), 'writer_old', /Alec’s app needs updating/, 'warn'],
    [readerStatus({ heartbeat: 'paused' }), 'paused', /Team relay is asleep/, 'warn'],
    [readerStatus({ recError: { code: 'E_RELAY_PAUSED' } }), 'paused', /Team relay is asleep/, 'warn'],
    [readerStatus({ heartbeat: 'offline' }), 'offline', /Couldn’t reach the team relay.*showing data as of /, 'quiet'],
    [readerStatus({ applied: false }), 'waiting', /Waiting for the first data from Alec/, 'quiet'],
  ];
  for (const [st, state, re, tone] of cases) {
    const f = A.deriveFreshness(st, { now: NOW });
    assert.equal(f.state, state, state);
    assert.equal(f.tone, tone, state);
    const html = S.renderFreshnessStrip(f);
    assert.match(html, re, state);
    assert.match(html, new RegExp(`data-state="${state}"`), state);
    assert.ok(html.length > 40, `${state}: never blank`);
  }
  // An 8-day-old capture is not yet amber; the rule is AFTER 8 days.
  assert.equal(A.deriveFreshness(readerStatus({ asOf: { spotify: ago(7 * DAY) } }), { now: NOW }).state, 'ok');
});

test('strip: hidden on the writer Mac and when sync is off; only data routes ask for it', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const S = await import(R('components/freshness-strip.js'));
  assert.deepEqual(A.deriveFreshness(writerStatus(), { now: NOW }), { show: false });
  assert.deepEqual(A.deriveFreshness({ role: 'off' }, { now: NOW }), { show: false });
  assert.equal(S.renderFreshnessStrip(A.deriveFreshness(writerStatus(), { now: NOW })), '');
  assert.equal(S.renderFreshnessStrip(null), '');
  for (const r of ['today', 'content', 'explore', 'music']) assert.equal(S.freshnessRouteWants(r), true, r);
  for (const r of ['settings', 'connections', 'status', 'roster', 'welcome']) assert.equal(S.freshnessRouteWants(r), false, r);
});

test('strip: every value escaped, no inline handlers, token-only CSS at ≥12px', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const S = await import(R('components/freshness-strip.js'));
  const evil = readerStatus({ writerLabel: '<img src=x onerror=alert(1)>', asOf: { '<b>x</b>': ago(DAY) } });
  const html = S.renderFreshnessStrip(A.deriveFreshness(evil, { now: NOW }));
  assert.ok(!html.includes('<img'), 'label escaped');
  assert.ok(!html.includes('<b>'), 'source key escaped');
  assert.doesNotMatch(html, /<[^>]*\son[a-z]+=/i, 'no inline handler attribute');
  const css = read('renderer/social/styles/20-freshness-strip.css');
  const strip = css.slice(0, css.indexOf('OWNER-DATA WRITES'));
  assert.doesNotMatch(strip.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b|rgb\(|oklch\(/i, 'tokens only');
  assert.match(strip, /font-size: max\(12px, var\(--fs-meta\)\)/);
  // 1.9 Plan D Task 8a: the reader's as-of is said once, in the top bar's
  // freshness pill; the shell no longer draws the strip in <main> (the module
  // stays, and the checks above still test it).
  const shell = read('renderer/social/layout/shell.js');
  assert.doesNotMatch(shell, /\$\{renderFreshnessStrip\(freshness\)\}/, 'the strip is not drawn above the screen body any more');
});

// ── Status / Welcome / Settings rows ─────────────────────────────────────────

test('status row: not_set_up when off; typed reader and writer shapes', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const SS = await import(R('adapters/status-sync-adapter.js'));
  assert.deepEqual(await SS.loadStatusSync({ api: {} }), { state: 'not_set_up' });
  const rd = A.statusSyncFrom(readerStatus(), { now: NOW });
  assert.equal(rd.state, 'ok'); assert.equal(rd.direction, 'receive'); assert.equal(rd.peerLabel, 'Alec');
  assert.equal(rd.lastAt, ago(DAY)); assert.equal(rd.lastReceivedAt, ago(10 * MIN)); assert.equal(rd.fixAction, null);
  const paused = A.statusSyncFrom(readerStatus({ heartbeat: 'paused' }), { now: NOW });
  assert.equal(paused.state, 'bad'); assert.equal(paused.reason, 'relay_paused'); assert.equal(paused.fixAction, 'wake_relay');
  const stale = A.statusSyncFrom(readerStatus({ asOf: { spotify: ago(12 * DAY) } }), { now: NOW });
  assert.equal(stale.state, 'warn'); assert.equal(stale.fixAction, 'check_now');
  const wr = A.statusSyncFrom(writerStatus(), { now: NOW });
  assert.equal(wr.state, 'ok'); assert.equal(wr.direction, 'send'); assert.equal(wr.lastSentAt, ago(30 * MIN)); assert.equal(wr.pendingCount, 0);
  const api = { sync: { editionStatus: async () => readerStatus() } };
  assert.equal((await SS.loadStatusSync({ api, now: NOW })).direction, 'receive');
});

test('welcome: waiting → receiving → done per artist, from the receiver', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const W = await import(R('adapters/welcome-sync-progress.js'));
  const artists = [{ id: 'acc-1', name: 'Elias' }, { id: 'acc-2', name: 'Delia' }];
  assert.equal(A.welcomeProgressFrom(readerStatus({ applied: false }), { artists }).state, 'waiting');
  const mid = A.welcomeProgressFrom(readerStatus(), { artists });
  assert.equal(mid.state, 'receiving');
  assert.deepEqual(mid.artists.map((a) => [a.name, a.state]), [['Elias', 'applied'], ['Delia', 'waiting']]);
  assert.equal(A.welcomeProgressFrom(readerStatus(), { artists: artists.slice(0, 1) }).state, 'done');
  const p = await W.loadWelcomeSyncProgress({ api: { sync: { editionStatus: async () => readerStatus() } }, artists });
  assert.equal(p.senderLabel, 'Alec'); assert.equal(p.state, 'receiving'); assert.equal(p.artists.length, 2);
  const off = await W.loadWelcomeSyncProgress({ api: {} });
  assert.equal(off.state, 'waiting'); assert.equal(off.senderLabel, 'the owner’s Mac');
  const V = await import(R('screens/welcome/view.js'));
  const html = V.renderSync({ step: 'sync', sync: p });
  assert.match(html, /Receiving from Alec/);
  assert.match(html, /Elias<\/span>.*Arrived/s);
  assert.match(html, /data-action="welcome-sync-check"/);
});

test('settings: Editions panel per partition; Check now (reader) / Publish now (writer); evidence panel hidden', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const Sy = await import(R('screens/settings/sections/sync.js'));
  const artists = [{ id: 'acc-1', name: '<Elias>' }];
  const rvm = { editions: A.editionsPanelFrom(readerStatus(), { artists }), sync: { evidence: null } };
  const rh = Sy.editionsPanel(rvm);
  assert.match(rh, /Editions/);
  assert.match(rh, /data-action="sn-edition-check"/);
  assert.doesNotMatch(rh, /sn-edition-publish/);
  assert.match(rh, /#9/); assert.match(rh, /3\.0 MB/); assert.match(rh, /&lt;Elias&gt;/); assert.match(rh, /Alec/);
  assert.equal(Sy.syncEvidencePanel(rvm), '', 'observation evidence hidden while editions are on');
  const wh = Sy.editionsPanel({ editions: A.editionsPanelFrom(writerStatus(), { artists }) });
  assert.match(wh, /data-action="sn-edition-publish"/);
  assert.doesNotMatch(wh, /sn-edition-check/);
  assert.equal(Sy.editionsPanel({ editions: A.editionsPanelFrom(null) }), '');
  assert.doesNotMatch(rh + wh, /<[^>]*\son[a-z]+=/i);
});

// ── read-only gating ─────────────────────────────────────────────────────────

test('gate: canWriteOwnerData reads collectRole AND the edition role; the dispatcher refuses the list', async () => {
  const C = await import(R('state/collect-role.js'));
  assert.equal(C.canWriteOwnerData({ collectRole: 'writer', editionRole: 'writer' }), true);
  assert.equal(C.canWriteOwnerData({ collectRole: 'writer', editionRole: 'off' }), true);
  assert.equal(C.canWriteOwnerData({ collectRole: 'reader', editionRole: 'off' }), false);
  assert.equal(C.canWriteOwnerData({ collectRole: 'writer', editionRole: 'reader' }), false);
  assert.equal(C.ownerDataOnly({ collectRole: 'reader' }, '<b>x</b>'), '');
  for (const a of C.OWNER_DATA_WRITE_ACTIONS) {
    assert.equal(C.isRefusedForReader('reader', { dataset: { action: a } }), true, a);
    assert.equal(C.isRefusedForReader('writer', { dataset: { action: a } }), false, a);
  }
  // KEPT for a reader: his own local things.
  for (const a of ['release-pin-today', 'journal-open-for', 'pitching-mark-seen', 'x-rpt-rename-open', 'ask-pin-remove', 'settings-export-workspace']) {
    assert.equal(C.OWNER_DATA_WRITE_ACTIONS.includes(a), false, a);
  }
  // Layer 2: the CSS hides exactly the list under html[data-owner-data="read"].
  const css = read('renderer/social/styles/20-freshness-strip.css');
  const hidden = [...css.matchAll(/html\[data-owner-data="read"\] \[data-action="([a-z0-9-]+)"\]/g)].map((m) => m[1]);
  assert.deepEqual(hidden, [...C.OWNER_DATA_WRITE_ACTIONS]);
  // Every listed action is a real one somewhere in the renderer (no typos).
  const seen = new Set();
  const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else if (p.endsWith('.js')) { const s = fs.readFileSync(p, 'utf8'); for (const m of s.matchAll(/['"]([a-z0-9-]+)['"]/g)) seen.add(m[1]); } } };
  walk(path.resolve(__dirname, '..', 'renderer', 'social'));
  for (const a of C.OWNER_DATA_WRITE_ACTIONS) assert.ok(seen.has(a), `${a} is not a real action`);
});

// A membership reader loses capture/import controls too (WRITER_ONLY_ACTIONS);
// an edition reader who is a manager keeps collection controls (collectRole
// governs those) but loses every owner-data write.
const READERS = [
  ['membership reader', { collectRole: 'reader', editionRole: 'reader' }, 'all'],
  ['edition reader (manager, not the writer)', { collectRole: 'writer', editionRole: 'reader' }, 'owner'],
];

test('gate: every gated screen renders NO owner-data write action in reader mode (and does for the writer)', async () => {
  const C = await import(R('state/collect-role.js'));
  const LISTED = new Set(C.OWNER_DATA_WRITE_ACTIONS.concat(C.WRITER_ONLY_ACTIONS));
  const P = await import(R('screens/music/release/page.js'));
  const V = await import(R('screens/music/release/view.js'));
  const L = await import(R('screens/music/pitching/log-view.js'));
  const F = await import(R('screens/music/pitching/followups-view.js'));
  const PV = await import(R('screens/music/pitching/view.js'));
  const RW = await import(R('components/release-window.js'));
  const PS = await import(R('screens/settings/personas.js'));
  const base = { activeArtistId: 'a1', workspace: { artists: [{ id: 'a1', name: 'A' }, { id: 'a2', name: 'B' }] }, discography: {} };
  const relVm = { id: 'r1', title: 'Song', artworkSource: 'lookup', artworkSuggestion: { url: 'x' }, placements: [], releaseDate: '2026-05-08T00:00:00Z' };
  const pitchRow = { id: 7, statusKey: 'pending', platformKey: 'dailyplaylists', platformName: 'Daily Playlists', source: 'manual', track: 'Song', datePitched: '2026-09-01' };
  const personasVm = { personas: [{ id: 'p1', name: 'Main', isPrimary: true, platformCount: 1, platforms: [{ platformKey: 'tiktok', label: 'Main TT', handle: 'x' }] }, { id: 'p2', name: 'Alt', isPrimary: false, platformCount: 0, platforms: [] }] };
  const screens = {
    'release page': (ctx) => P.renderReleasePage(relVm, ctx),
    'release detail view': (ctx) => V.renderReleaseDetailView({ id: 'r1', title: 'Song', platforms: [] }, ctx),
    'pitch log': (ctx) => L.renderLog({ submissions: [pitchRow], truth: {} }, ctx),
    'pitch misattribution': (ctx) => F.renderMisattribution([{ text: 'x', rowIds: [7], matchedArtistId: 'a2', matchedArtistName: 'B', count: 1 }], { submissions: [pitchRow] }, ctx),
    'pitching page': (ctx) => PV.renderPlaylistingView({ submissions: [pitchRow], truth: {} }, { ...ctx, playlistingTab: 'log' }),
    'release window': (ctx) => RW.renderReleaseWindow({ status: 'ok', vm: { window: null, release: { releaseDay: '2026-10-01' } } }, { releaseId: 'r1', reader: !C.canWriteOwnerData(ctx) }),
    'settings personas': (ctx) => PS.renderSettingsPersonas({ personas: personasVm }, { ...ctx, personaAccountMenu: '*' }),
  };
  for (const [name, render] of Object.entries(screens)) {
    const writer = actionsIn(render({ ...base, collectRole: 'writer', editionRole: 'writer' }));
    assert.ok(writer.some((a) => C.OWNER_DATA_WRITE_ACTIONS.includes(a)), `${name}: the writer fixture must show a write, or this proves nothing (${writer.join(' ')})`);
    for (const [who, roles, scope] of READERS) {
      const html = render({ ...base, ...roles });
      const bad = actionsIn(html).filter((a) => (scope === 'all' ? LISTED.has(a) : C.OWNER_DATA_WRITE_ACTIONS.includes(a)));
      assert.deepEqual(bad, [], `${name} (${who}) still renders ${bad.join(', ')}`);
      assert.doesNotMatch(html, /<[^>]*\son(click|change|input|submit)=/i, `${name}: no inline handlers`);
    }
  }
});

// ── relabel + join frame + wiring ────────────────────────────────────────────

test('relabel: a reader sees the writer where the data says "this Mac"; the writer is unchanged', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const AC = await import(R('components/about-card.js'));
  assert.equal(A.relabelThisMac('Captured on this Mac', { editionRole: 'reader', writerLabel: 'Alec' }), 'Captured on Alec');
  assert.equal(A.relabelThisMac('Captured on this Mac', { editionRole: 'writer', collectRole: 'writer', writerLabel: 'Alec' }), 'Captured on this Mac');
  assert.equal(A.relabelThisMac('This Mac', { collectRole: 'reader' }), 'The owner’s Mac');
  const p = { collector: { lane: 'auto', method: null, device: 'this Mac' }, whose: {}, metric: {} };
  assert.match(AC.renderAboutCard(p, { collectorLabel: 'Alec' }), / on Alec\./);
  assert.match(AC.renderAboutCard(p, {}), / on this Mac\./);
});

test('join frame: the illustration is a compact band (≤120px), not the 188px card panel', () => {
  const css = read('renderer/social/styles/20-welcome.css');
  const m = /\.wel-art\.wel-art--inline \{[^}]*height: (\d+)px/.exec(css);
  assert.ok(m, 'inline art has its own height');
  const h = Number(m[1]);
  assert.ok(h >= 96 && h <= 120, `band height ${h}px`);
});

test('wiring: app.js reads the edition status, stamps the owner-data attribute and feeds the strip', () => {
  const app = read('renderer/social/app.js');
  assert.match(app, /refreshEditionSync\(\)/);
  assert.match(app, /onEditionChanged\(/);
  assert.match(app, /dataset\.ownerData = 'read'/);
  assert.match(app, /freshness: _freshnessNow\(\)/);
  const ctx = read('renderer/social/ctx/build-ctx.js');
  assert.match(ctx, /'editionRole'/);
});
