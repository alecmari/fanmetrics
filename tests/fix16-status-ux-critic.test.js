'use strict';

// fix16 status-ux revision 2: the critic's variant attacks, as permanent tests.
// C1 sporadic sources never raise "lagging" (+ active-artist scope), C2 check-now
// reasons, C3 a capture Mac with the relay asleep is not "waiting for the capture Mac",
// C4 heartbeat error, C5/C6 clamp ceilings, C7/C8 behaviour of the Settings actions.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const NOW = Date.parse('2026-09-30T12:00:00Z');
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();

let A; let ST; let SY; let GEN; let WS;
const toasts = [];
test.before(async () => {
  A = await import(R('adapters/edition-sync-adapter.js'));
  ST = await import(R('adapters/status-adapter.js'));
  SY = await import(R('screens/settings/sections/sync.js'));
  GEN = await import(R('screens/settings/pages/general.js'));
  WS = await import(R('screens/settings/workspace.js'));
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
});
test.after(() => { delete globalThis.window; delete globalThis.document; delete globalThis.__SA_TOAST_SPY__; });
test.beforeEach(() => { toasts.length = 0; });

function status({ role = 'reader', hb = 'ok', parts = {}, publisher = {} } = {}) {
  return A.normalizeEditionStatus({
    role, publisher,
    receiver: { lastCheckAt: ago(5 * MIN), partitions: parts },
    heartbeat: { state: hb, at: ago(MIN), beats: 1 },
  });
}
const part = (asOf, extra = {}) => ({ localPartition: 'artist:a', appliedSeq: 1, asOf, appliedAt: ago(10 * MIN), ...extra });

// ── C1 ─────────────────────────────────────────────────────────────────────
test('C1: sporadic pitch sources (submithub, groover) never raise "lagging"', () => {
  const st = status({ parts: { 'artist:1': part({ spotify: ago(DAY), tiktok: ago(DAY), submithub: '2026-06-16', groover: '2026-07-13' }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'ok');
  assert.equal(A.statusSyncFrom(st, { now: NOW }).state, 'ok');
  // they still appear in the per-source tooltip, with real words
  const labels = A.perSourceAsOf(st, { now: NOW }).map((s) => s.label);
  assert.ok(labels.includes('SubmitHub') && labels.includes('Groover'));
});

test('C1: a stalled capture source still lags, and uses real platform words', () => {
  const st = status({ parts: { 'artist:1': part({ spotify: ago(DAY), applemusic: ago(20 * DAY), submithub: '2026-06-16' }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.state, 'lagging');
  assert.match(f.lead, /Apple Music/);
  assert.doesNotMatch(f.lead, /Applemusic|Submithub/);
  assert.deepEqual(f.laggingSources, ['Apple Music']);
});

test('C1 excellence: the strip scopes to the open artist when its partition is present', () => {
  const st = status({ parts: {
    'artist:1': part({ spotify: ago(DAY) }, { localPartition: 'artist:1' }),
    'artist:2': part({ spotify: ago(30 * DAY), tiktok: ago(DAY) }, { localPartition: 'artist:2' }),
  } });
  assert.equal(A.deriveFreshness(st, { now: NOW, artistId: '1' }).state, 'ok');
  assert.equal(A.deriveFreshness(st, { now: NOW, artistId: '2' }).state, 'lagging');
  // an artist with no partition falls back to the whole roster
  assert.equal(A.deriveFreshness(st, { now: NOW, artistId: '9' }).state, 'lagging');
  assert.equal(A.deriveFreshness(st, { now: NOW }).state, 'lagging');
});

// ── C2 ─────────────────────────────────────────────────────────────────────
async function fix(run, result) {
  globalThis.window = { api: { sync: { checkNow: async () => result, publishNow: async () => result } } };
  return ST.runStatusFix(run);
}

test('C2: Check now with an unanswered relay does not claim this Mac receives nothing', async () => {
  const r = await fix('edition-check', { status: 'skipped', reason: 'role_unknown' });
  assert.equal(r.ok, false);
  assert.match(r.message, /relay hasn’t answered yet/);
  assert.doesNotMatch(r.message, /does not receive/);
  assert.match((await fix('edition-check', { status: 'skipped', reason: 'signed_out' })).message, /Sign in to the team/);
  assert.match((await fix('edition-check', { status: 'skipped', reason: 'is_writer' })).message, /does not receive data/);
});

// ── C3 ─────────────────────────────────────────────────────────────────────
test('C3: a capture Mac relaunched with the relay asleep never shows the reader strip', () => {
  const st = status({ role: 'off', hb: 'paused', publisher: { lastPublishAt: ago(60 * MIN) } });
  assert.equal(A.deriveFreshness(st, { now: NOW }).show, false);
  // remembered writer role alone is enough
  assert.equal(A.deriveFreshness(status({ role: 'off', hb: 'paused' }), { now: NOW, lastConfirmedRole: 'writer' }).show, false);
  // the Status row still says what is wrong, and the press is the sender's
  const row = A.statusSyncFrom(st, { now: NOW });
  assert.notEqual(row.state, 'not_set_up');
  assert.equal(row.fixAction, 'publish_now');
});

test('C3: role off asserts no direction: no "waiting for the first data from the capture Mac"', () => {
  const f = A.deriveFreshness(status({ role: 'off', hb: 'paused' }), { now: NOW });
  assert.equal(f.show, true);
  assert.doesNotMatch(f.tail, /waiting for the first data/);
  // a remembered reader may say it
  const r = A.deriveFreshness(status({ role: 'off', hb: 'paused' }), { now: NOW, lastConfirmedRole: 'reader' });
  assert.match(r.tail, /waiting for the first data/);
});

// ── C4 ─────────────────────────────────────────────────────────────────────
test('C4: heartbeat "error" on a set-up Mac is not "Not set up yet"', () => {
  const st = status({ role: 'off', hb: 'error' });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.show, true);
  assert.match(f.lead, /Couldn’t confirm/);
  const row = A.statusSyncFrom(st, { now: NOW });
  assert.notEqual(row.state, 'not_set_up');
  assert.equal(row.fixAction, 'check_now');
});

// ── C5 / C6 ────────────────────────────────────────────────────────────────
test('C5: a future appliedAt cannot vouch for a future capture', () => {
  const future = new Date(NOW + 40 * DAY).toISOString();
  const st = status({ parts: { 'artist:1': part({ spotify: future }, { appliedAt: future }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.clamped, true);
  assert.equal(A.newestCaptureAt(st, { now: NOW }), new Date(NOW).toISOString());
});

test('C6: tomorrow (writer a time zone ahead) is today, unflagged, still a day-only figure', () => {
  const d = new Date(NOW + DAY);
  const tomorrow = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const st = status({ parts: { 'artist:1': part({ applemusic: tomorrow }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.notEqual(f.clamped, true);
  assert.doesNotMatch(f.figure, /\d\d:\d\d/);
});

test('C6: a date-only value far in the future is flagged and still printed as a day', () => {
  const st = status({ parts: { 'artist:1': part({ spotify: '2027-03-01' }) } });
  const f = A.deriveFreshness(st, { now: NOW });
  assert.equal(f.clamped, true);
  assert.doesNotMatch(f.figure, /\d\d:\d\d/);
  assert.match(f.tail, /ahead of this Mac’s clock/);
});

// ── C7 / C8: actions driven with stubs ─────────────────────────────────────
test('C7: Settings toggles toast the failure and not success (login item, keep awake)', async () => {
  globalThis.window = { api: { app: {
    loginItemSet: async () => ({ ok: false, error: 'Settings file is corrupt.' }),
    keepAwakeSet: async () => ({ ok: false, error: 'Settings file is corrupt.' }),
  } } };
  const ctx = { keepRunning: { loginItem: { supported: true, enabled: false }, keepAwake: { enabled: false } } };
  await GEN.keepRunningActions['sn-toggle-login-item'](null, ctx, 'click');
  await GEN.keepRunningActions['sn-toggle-keep-awake'](null, ctx, 'click');
  assert.deepEqual(toasts.map((t) => t.kind), ['error', 'error']);
  assert.match(toasts[0].text, /corrupt/);
});

test('C7/C8: a reader turning the switch off is asked first; a declined ask changes nothing', async () => {
  let patched = 0;
  globalThis.window = { api: { settings: { patch: async () => { patched += 1; return { success: true }; } } } };
  // confirmModal resolves false with no DOM: the owner declined
  for (const role of ['reader', 'off']) {
    SY.editionSwitchWords({ editionStatus: { role: 'reader' } }); // remember: this Mac is a reader
    const ctx = { settingsChassis: { editionStatus: { role }, editionSyncEnabled: true } };
    await SY.syncSectionActions['sn-edition-switch']({ dataset: { on: 'false' } }, ctx, 'click');
    assert.equal(patched, 0, `role ${role}: declined confirm must not write the setting`);
  }
});

test('C8: a writer turning the switch off is not asked', async () => {
  let patched = 0;
  globalThis.window = { api: { settings: { patch: async () => { patched += 1; return { success: true }; } } } };
  SY.editionSwitchWords({ editionStatus: { role: 'writer' } });
  const ctx = { settingsChassis: { editionStatus: { role: 'writer' }, editionSyncEnabled: true } };
  await SY.syncSectionActions['sn-edition-switch']({ dataset: { on: 'false' } }, ctx, 'click');
  assert.equal(patched, 1);
});

test('C7: saving the update token checks the feed and toasts the real outcome', async () => {
  globalThis.document = { getElementById: (id) => (id === 'ws-update-token-input' ? { value: 'ghp_x' } : null) };
  globalThis.window = { api: { app: {
    saveUpdateToken: async () => ({ success: true }),
    checkUpdate: async () => ({ ok: false, checked: true, state: 'error', message: 'HttpError: 401 Unauthorized' }),
    updaterStatus: async () => ({ state: 'error' }),
  } } };
  const ctx = {};
  await WS.workspaceActions['settings-save-update-token'](null, ctx, 'click');
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].kind, 'error');
  assert.match(toasts[0].text, /Update token saved, but: The update token was refused/);
  assert.equal(ctx.updateCheckOutcome.ok, false);

  // a good token: success toast, no standing error note
  globalThis.window.api.app.checkUpdate = async () => ({ ok: true, checked: true });
  toasts.length = 0;
  const ctx2 = {};
  await WS.workspaceActions['settings-save-update-token'](null, ctx2, 'click');
  assert.equal(toasts[0].kind, 'success');
});

test('C7 excellence: a refused token stays visible in the Updates card after the toast fades', () => {
  const html = WS.renderSettingsWorkspace({}, { updateCheckOutcome: { ok: false, tone: 'error', message: 'The update token was refused. Paste a new one in Settings.' } });
  assert.match(html, /data-update-check-note="error"/);
  assert.match(html, /update token was refused/);
  // the updater's own error state alone also raises it
  const h2 = WS.renderSettingsWorkspace({}, { updaterStatus: { state: 'error', mode: 'private-auto-manual', message: '401 Unauthorized' } });
  assert.match(h2, /update token was refused/);
  // nothing wrong, nothing said
  assert.doesNotMatch(WS.renderSettingsWorkspace({}, {}), /data-update-check-note/);
});
