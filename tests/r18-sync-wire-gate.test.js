'use strict';

// Release 18 sync-wire (docs/PLAN-TEAM-SYNC.md addendum 2026-10-26).
//
// Pins:
//   - capture-gate: a reader's gate opens only on a FORMAT-2 base partition in
//     its reader state (never an org row, never a service partition, never a
//     format-1 base); the main computer's opens on its own cutover record;
//     the env pair counts as cut over; open is monotonic; onOpen fires once;
//     a 'seed' is never gated; the refusal names who unblocks it;
//   - the lease manager asks the gate before every non-seed acquire (also every
//     acquireSet child), nothing reaches the server when it refuses, and a gate
//     that throws refuses (fail closed);
//   - the words: main's preCutoverMessage and the renderer's preCutoverReason
//     say the same thing; leaseRefusalMessage maps E_LEASE_PRE_CUTOVER;
//   - the seed panel's outcome: "Team switched to shared streaming history"
//     only when main recorded the cutover; a partial run says it did not
//     switch and keeps what to retry; cutoverText per reason;
//   - TEAM_CAPTURE.STATUS answers `waiting` from the gate; Settings › Team
//     draws the waiting row; the Connections lane shows the reason on Start;
//   - bundle-run settle treats a gate refusal as waiting (never cancels).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

delete process.env.SA_TEAM_CAPTURE;
delete process.env.SA_SERVICE_EDITIONS;

const BASE = makeTempBase('r18-sync-wire-gate');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { createCaptureGate, appliedFormat2Base, personOf, GATE_CODE } = require('../electron/v2/sync/capture-gate');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');
const teamCapture = require('../electron/capture/team-capture');
const flags = require('../electron/v2/sync/team-flags');
const seedMod = require('../electron/v2/sync/service-seed');
const handlersMod = require('../electron/ipc/team-capture-handlers');

const ROOT = path.resolve(__dirname, '..');
const imp = (rel) => import('file://' + path.join(ROOT, rel));
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();
let n = 0;
function newDb() {
  const file = path.join(BASE, `mac-${++n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  return new DatabaseSync(file);
}
function readerRow(db, partition, asOf) {
  db.prepare(`INSERT INTO main.edition_reader_state (partition, applied_seq, applied_at, writer_head, as_of_json, content_hash, row_count)
              VALUES (?, 1, '2026-10-26T12:00:00.000Z', 'wh', ?, 'h', 0)`).run(partition, JSON.stringify(asOf));
}
const noop = () => ({ unref() {} });
const TIMERS = { setTimeout: noop, clearTimeout() {}, setInterval: noop, clearInterval() {} };

// ── capture-gate ─────────────────────────────────────────────────────────────

test('format-2 base proof: only an artist base partition applied from a format-2 edition counts', () => {
  const db = newDb();
  assert.equal(appliedFormat2Base(db), false, 'a fresh Mac has seen nothing');
  readerRow(db, 'org', { __format: 2 });
  readerRow(db, 'artist:acc-mel:spotify', { __format: 2 });
  readerRow(db, 'artist:acc-kit', { built_at: 'x' }); // format 1 (no marker)
  assert.equal(appliedFormat2Base(db), false, 'org rows, service partitions and format-1 bases are not proof');
  readerRow(db, 'artist:acc-mel', { __format: 2, __built_at: 'x' });
  assert.equal(appliedFormat2Base(db), true);
  assert.equal(appliedFormat2Base(null), false);
  assert.equal(appliedFormat2Base({ prepare() { throw new Error('closed'); } }), false, 'an unreadable database is not proof');
});

test('the reader gate: closed with who unblocks it, opens on a format-2 base, monotonic, onOpen once; seeds never gated', async () => {
  const db = newDb();
  let label = 'Alec’s MacBook Pro';
  const gate = createCaptureGate({ getDb: () => db, getContext: async () => ({ isWriter: false }), cutoverDone: () => false, writerLabel: () => label });
  let opened = 0;
  gate.onOpen(() => { opened += 1; });
  assert.deepEqual(await gate.check({ service: 'spotify', kind: 'capture' }), { code: GATE_CODE, self: false, by: 'Alec' });
  assert.deepEqual(await gate.check({ service: 'pitches', kind: 'reorganise' }), { code: GATE_CODE, self: false, by: 'Alec' });
  assert.equal(await gate.check({ service: 'apple', kind: 'seed' }), null, 'the seed lease is what performs the cutover');
  label = null;
  assert.deepEqual(await gate.check({}), { code: GATE_CODE, self: false, by: null });
  readerRow(db, 'artist:acc-mel', { __format: 2 });
  assert.equal(await gate.check({ service: 'spotify' }), null);
  assert.equal(opened, 1);
  db.exec('DELETE FROM main.edition_reader_state');
  assert.equal(gate.isOpen(), true, 'once open, open (a later reset of the reader state never closes it)');
  assert.equal(gate.recheck(), true);
  assert.equal(opened, 1, 'told once');
});

test('the main computer’s gate: closed (self) until its own cutover record; the env pair counts as cut over', async () => {
  let done = false;
  const gate = createCaptureGate({ getDb: () => newDb(), getContext: async () => ({ isWriter: true }), cutoverDone: () => done, writerLabel: () => 'Alec’s Mac' });
  assert.deepEqual(await gate.check({ service: 'spotify' }), { code: GATE_CODE, self: true, by: null });
  done = true;
  assert.equal(await gate.check({ service: 'spotify' }), null);

  // Default record reader: team-flags.teamCutoverInEffect (env pair, else the settings record).
  const envGate = createCaptureGate({ getDb: () => null, getContext: async () => ({ isWriter: true }), env: { SA_TEAM_CAPTURE: '1', SA_SERVICE_EDITIONS: '1' } });
  assert.equal(await envGate.check({}), null, 'dev and tests: the env pair already builds format 2');
  const settings = {};
  flags._setSettingsLoaderForTests(() => settings);
  try {
    const recGate = createCaptureGate({ getDb: () => null, getContext: async () => ({ isWriter: true }), env: {} });
    assert.equal((await recGate.check({})).code, GATE_CODE);
    assert.equal(flags.teamCutoverInEffect({}), false);
    const m = await flags.markTeamCutoverDone({ at: '2026-10-26T12:00:00.000Z', save: async (p) => { Object.assign(settings, p); return { success: true }; } });
    assert.equal(m.ok, true);
    assert.equal(flags.teamCutoverInEffect({}), true);
    assert.equal(await recGate.check({}), null);
    assert.equal(flags.teamCutoverInEffect({ SA_TEAM_CAPTURE: '1' }), false, 'an inconsistent env pair is not cut over');
  } finally { flags._resetForTests(); }
  // A context that cannot be read is never the main computer.
  const blind = createCaptureGate({ getDb: () => null, getContext: async () => { throw new Error('x'); }, cutoverDone: () => false, writerLabel: () => { throw new Error('y'); } });
  assert.deepEqual(await blind.check({}), { code: GATE_CODE, self: false, by: null });
});

test('personOf: a device label to a first name; generic labels say nothing', () => {
  assert.equal(personOf('Alec’s MacBook Pro'), 'Alec');
  assert.equal(personOf("Al's Mac mini"), 'Al');
  // Fix round 1: only a possessive names a person; a place or a model never does.
  assert.equal(personOf('Alec'), null);
  assert.equal(personOf('Office iMac'), null);
  assert.equal(personOf('Studio Mac'), null);
  assert.equal(personOf('Office'), null);
  assert.equal(teamCapture.preCutoverMessage('spotify', { by: personOf('Office iMac') }), 'Streaming captures start after the team owner publishes the team’s streaming history.');
  assert.equal(personOf('MacBook Pro'), null);
  assert.equal(personOf('Mac mini'), null);
  assert.equal(personOf(''), null);
  assert.equal(personOf(null), null);
});

// ── the lease manager asks the gate ───────────────────────────────────────────

function fakeTransport() {
  const calls = [];
  return {
    calls,
    acquire: async (a) => { calls.push(['acquire', a.service, a.kind]); return { lease_id: `L-${a.service}`, fence: 1, server_now: new Date().toISOString() }; },
    heartbeat: async () => ({ ok: true }),
    release: async (a) => { calls.push(['release', a && a.service]); return { ok: true }; },
    status: async () => [],
  };
}

test('lease manager: the gate refuses before the server is asked; seeds pass; a throwing gate fails closed; acquireSet children are gated', async () => {
  const t = fakeTransport();
  let shut = { code: GATE_CODE, self: false, by: 'Alec' };
  const seen = [];
  const mgr = createCaptureLeaseManager({
    transport: t, timers: TIMERS, getContext: async () => ({ signedIn: true, orgId: 'o', installId: 'i' }),
    gate: async (a) => { seen.push(`${a.service}:${a.kind}`); if (shut instanceof Error) throw shut; return shut; },
  });
  const r = await mgr.acquire({ service: 'spotify', accountId: 'acc', artistId: 'art' });
  assert.deepEqual(r, { code: GATE_CODE, self: false, by: 'Alec', ok: false });
  assert.deepEqual(t.calls, [], 'nothing reached the server');
  assert.equal(mgr.current(), null);
  assert.match(teamCapture.leaseRefusalMessage('spotify', r), /^Streaming captures start after Alec publishes the team’s streaming history\.$/);

  const set = await mgr.acquireSet([{ service: 'spotify', kind: 'reorganise' }, { service: 'pitches', kind: 'reorganise' }]);
  assert.equal(set.ok, false);
  assert.equal(set.code, GATE_CODE);
  assert.deepEqual(t.calls, [], 'no child reached the server either');

  const seed = await mgr.acquire({ service: 'apple', accountId: 'acc', artistId: 'art', kind: 'seed' });
  assert.equal(seed.ok, true, 'the seed lease is never gated');
  assert.ok(!seen.includes('apple:seed'), 'the gate is not even asked for a seed');
  await mgr.release('released');

  shut = new Error('db closed');
  const thrown = await mgr.acquire({ service: 'spotify', accountId: 'acc', artistId: 'art' });
  assert.deepEqual([thrown.ok, thrown.code], [false, 'E_LEASE_GATE']);

  shut = null;
  const go = await mgr.acquire({ service: 'spotify', accountId: 'acc', artistId: 'art' });
  assert.equal(go.ok, true, 'an open gate changes nothing');
  await mgr.release('released');
});

// ── words ────────────────────────────────────────────────────────────────────

test('words: main and the renderer say the same thing; pitches and the main computer have their own', async () => {
  const A = await imp('renderer/social/adapters/team-capture-adapter.js');
  const cases = [
    ['spotify', { self: false, by: 'Alec' }, 'Streaming captures start after Alec publishes the team’s streaming history.'],
    ['apple', { self: false, by: null }, 'Streaming captures start after the team owner publishes the team’s streaming history.'],
    ['spotify', { self: true, by: null }, 'Streaming captures start after you publish the team’s streaming history (Settings › Team › Streaming history).'],
    ['pitches', { self: false, by: 'Alec' }, 'Pitch work shared with the team starts after Alec publishes the team’s streaming history.'],
  ];
  for (const [svc, w, words] of cases) {
    assert.equal(teamCapture.preCutoverMessage(svc, w), words);
    assert.equal(teamCapture.leaseRefusalMessage(svc, { code: GATE_CODE, ...w }), words);
    assert.equal(`${A.preCutoverReason(svc, w)}.`, words, 'the renderer mirror');
  }
  assert.equal(A.preCutoverReason('spotify', null), null);
  for (const [, , words] of cases) assert.equal(/E_[A-Z_]+/.test(words), false);
});

test('seed words: the switch-over sentence per outcome; the panel only says "switched" when main recorded it', async () => {
  assert.equal(seedMod.cutoverText({ done: true }), seedMod.CUTOVER_DONE_WORDS);
  assert.match(seedMod.CUTOVER_DONE_WORDS, /^Team switched to shared streaming history\./);
  assert.equal(seedMod.cutoverText({ done: true, already: true }), seedMod.CUTOVER_ALREADY_WORDS);
  assert.equal(seedMod.cutoverText({ done: false, reason: 'incomplete' }), seedMod.CUTOVER_INCOMPLETE_WORDS);
  // Fix 1: a partial run never freezes the teammates' numbers (edition-receiver formatDowngrade).
  assert.match(seedMod.CUTOVER_INCOMPLETE_WORDS, /until then streaming captures wait on every Mac, and teammates keep receiving this Mac’s numbers as before\.$/);
  assert.equal(seedMod.cutoverText({ done: false, reason: 'not_saved' }), seedMod.CUTOVER_NOT_SAVED_WORDS);
  assert.equal(seedMod.cutoverText({ done: false, reason: 'refused' }), null);
  assert.equal(seedMod.cutoverText(null), null);

  const S = await imp('renderer/social/screens/settings/sections/team-seed.js');
  const ok = S.seedOutcome({ ok: true, published: 4, failed: [], stopped: false, text: 'Published 4 histories to the team (one per artist and service).', cutover: { done: true, already: false }, cutoverText: seedMod.CUTOVER_DONE_WORDS });
  assert.equal(ok.failed, false);
  assert.equal(ok.text, `Published 4 histories to the team (one per artist and service). ${seedMod.CUTOVER_DONE_WORDS}`);
  assert.deepEqual(ok.toast, { kind: 'success', text: 'Team switched to shared streaming history' });

  const again = S.seedOutcome({ ok: true, published: 0, already: 4, failed: [], text: 'Nothing to publish: 4 already had history on the team and were left alone.', cutover: { done: true, already: true }, cutoverText: seedMod.CUTOVER_ALREADY_WORDS });
  assert.equal(again.failed, false);
  assert.equal(again.toast, null, 'an idempotent re-run says it in the notice, no toast');

  const partialText = seedMod.resultText({ published: 3, failed: [{ artist: 'Elias', service: 'spotify', reason: 'the team server refused it' }] });
  const partial = S.seedOutcome({ ok: true, published: 3, failed: [{ artist: 'Elias', service: 'spotify', code: 'E_LEASE_NOT_PERMITTED' }], text: partialText, cutover: { done: false, reason: 'incomplete' }, cutoverText: seedMod.CUTOVER_INCOMPLETE_WORDS });
  assert.equal(partial.failed, true);
  assert.match(partial.text, /1 wasn’t published: Elias · Spotify \(the team server refused it\)\. Run this again later; it only sends what is still missing\. The team has not switched to shared streaming history yet\./);
  assert.equal(partial.toast.kind, 'warn');
  assert.equal(/switched to shared streaming history\./.test(partial.text.replace('has not switched', '')), false, 'never claims the switch');

  const notSaved = S.seedOutcome({ ok: true, published: 0, failed: [], text: 'Nothing to publish.', cutover: { done: false, reason: 'not_saved' }, cutoverText: seedMod.CUTOVER_NOT_SAVED_WORDS });
  assert.equal(notSaved.failed, true);
  const refused = S.seedOutcome({ ok: false, code: 'E_SEED_NOT_WRITER', message: seedMod.refusalWords('E_SEED_NOT_WRITER'), cutover: { done: false, reason: 'refused' }, cutoverText: null });
  assert.equal(refused.failed, true);
  assert.equal(refused.text, seedMod.refusalWords('E_SEED_NOT_WRITER'));
  assert.equal(S.seedOutcome(null).failed, true);
});

// ── STATUS, Settings, Connections ─────────────────────────────────────────────

test('TEAM_CAPTURE.STATUS answers `waiting` from the gate (token-free); null once open or with no gate', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const CHANNELS = { TEAM_CAPTURE: { STATUS: 's', WATCH: 'w', PARTITIONS: 'p', CHANGED: 'c' } };
  let g = async () => ({ code: GATE_CODE, self: false, by: 'Alec', leaseId: 'never-crosses' });
  handlersMod.registerTeamCaptureHandlers({
    ipcMain, CHANNELS, validateSender: () => true,
    deps: { isEnabled: () => true, getLeaseManager: () => ({ status: () => ({ services: {} }) }), getGate: () => g },
  });
  const ev = { senderFrame: { url: 'file:///x' }, sender: { id: 1 } };
  let s = await handlers.get('s')(ev, {});
  assert.deepEqual(s.waiting, { self: false, by: 'Alec' });
  g = async () => null;
  s = await handlers.get('s')(ev, {});
  assert.equal(s.waiting, null);
  g = null;
  s = await handlers.get('s')(ev, {});
  assert.equal(s.waiting, null);
  assert.equal(handlersMod.waitingDto({ code: 'E_LEASE_HELD' }), null);
});

test('Connections lane: Start says why while captures wait; one calm line on the plate', async () => {
  const A = await imp('renderer/social/adapters/team-capture-adapter.js');
  const V = await imp('renderer/social/screens/connections/team-capture-view.js');
  const status = { ok: true, enabled: true, available: true, services: {}, waiting: { self: false, by: 'Alec' } };
  const vm = A.buildTeamCaptureVM({ status, scope: 'streaming', artistId: 'acc-mel', artistName: 'Elias' });
  for (const r of vm.rows) {
    assert.equal(r.canStart, false, r.service);
    assert.equal(r.reason, A.preCutoverReason(r.service, status.waiting));
  }
  assert.equal(vm.waiting.text, 'Streaming captures start after Alec publishes the team’s streaming history.');
  const html = V.renderTeamCapturePage(vm, { artistName: 'Elias' });
  assert.match(html, /data-wait="cutover">Streaming captures start after Alec publishes the team’s streaming history\.</);
  const open = A.buildTeamCaptureVM({ status: { ...status, waiting: null }, scope: 'streaming', artistId: 'acc-mel' });
  assert.equal(open.waiting, null);
  assert.equal(open.rows.find((r) => r.service === 'spotify').canStart, true);
  // A role that may not capture still reads as the role reason (the gate never hides it).
  const viewer = A.buildTeamCaptureVM({ status, scope: 'none', artistId: 'acc-mel' });
  assert.equal(viewer.rows[0].reason, 'Your role in this team can’t start captures');
});

test('Settings › Team: the switch row says captures wait for the team’s streaming history while main’s gate is shut', async () => {
  const SW = await imp('renderer/social/screens/settings/sections/team-capture-switch.js');
  const api = {
    settings: { load: async () => ({ teamCapture: true }) },
    teamCapture: { status: async () => ({ ok: true, enabled: true, waiting: { self: false, by: 'Alec', extra: 'x' } }) },
  };
  assert.deepEqual(await SW.loadTeamCaptureSwitch(api), { saved: true, effective: true, cutover: false, waiting: { self: false, by: 'Alec' } });
  const off = { ...api, teamCapture: { status: async () => ({ ok: true, enabled: false, waiting: { self: false, by: 'Alec' } }) } };
  assert.equal((await SW.loadTeamCaptureSwitch(off)).waiting, null, 'not running: nothing waits');
  assert.equal(SW.cutoverWaitWords({ self: false, by: 'Alec' }), 'Streaming captures start after Alec publishes the team’s streaming history.');
  assert.equal(SW.cutoverWaitWords(null), null);

  const team = await imp('renderer/social/screens/settings/sections/team.js');
  const teamVm = (capture) => ({
    editionSyncEnabled: true,
    team: {
      identity: { available: true, enabled: true, signedIn: true, established: true, loadError: null, orgId: 'org-1' },
      draft: { email: '', role: '' }, busy: false, notice: null, issued: null, error: null, capture,
    },
  });
  const ctx = { cloudMemberships: [{ orgId: 'org-1', role: 'manager' }] };
  const html = team.renderTeamSection(teamVm({ saved: true, effective: true, cutover: false, waiting: { self: false, by: 'Alec' } }), ctx);
  assert.match(html, /Waiting for the team’s streaming history/);
  assert.match(html, /Streaming captures start after Alec publishes the team’s streaming history\./);
  const none = team.renderTeamSection(teamVm({ saved: true, effective: true, cutover: false, waiting: null }), ctx);
  assert.equal(/Waiting for the team’s streaming history/.test(none), false);
  const notRunning = team.renderTeamSection(teamVm({ saved: true, effective: false, cutover: false, waiting: { self: false, by: 'Alec' } }), ctx);
  assert.equal(/Waiting for the team’s streaming history/.test(notRunning), false, 'a restart pending is said by its own row');
});

// Fix round 1: the row follows main's change push while the page stays open.
test('Settings › Team: the waiting row goes away when main says the gate opened, without leaving the page', async () => {
  const team = await imp('renderer/social/screens/settings/sections/team.js');
  let waiting = { self: false, by: 'Alec' };
  const api = {
    settings: { load: async () => ({ teamCapture: true }) },
    teamCapture: { status: async () => ({ ok: true, enabled: true, waiting }) },
  };
  const state = {
    editionSyncEnabled: true,
    settingsChassis: {
      team: {
        identity: { available: true, enabled: true, signedIn: true, established: true, loadError: null, orgId: 'org-1' },
        draft: { email: 'al@example.com', role: 'manager' }, busy: false, notice: null, issued: null, error: null,
        capture: { saved: true, effective: true, cutover: false, waiting: { self: false, by: 'Alec' }, busy: false },
      },
    },
  };
  const ctx = { cloudMemberships: [{ orgId: 'org-1', role: 'manager' }] };
  const vm = () => ({ editionSyncEnabled: true, team: state.settingsChassis.team });
  assert.match(team.renderTeamSection(vm(), ctx), /Waiting for the team’s streaming history/);
  assert.equal(await team.refreshTeamCaptureState(state, api), false, 'nothing changed: no repaint');
  waiting = null; // the capture gate opened (a format-2 base applied)
  assert.equal(await team.refreshTeamCaptureState(state, api), true);
  assert.equal(state.settingsChassis.team.capture.waiting, null);
  assert.equal(state.settingsChassis.team.draft.email, 'al@example.com', 'the rest of the section is untouched');
  assert.equal(/Waiting for the team’s streaming history/.test(team.renderTeamSection(vm(), ctx)), false);
  assert.equal(await team.refreshTeamCaptureState({}, api), false, 'no Team section loaded: nothing to do');
  // app.js asks for it on every TEAM_CAPTURE changed push while Settings is open.
  const app = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  assert.match(app, /onTeamCaptureChanged\(\(\) => \{\n(?:.*\n){0,4}\s+if \(state\.route === 'settings' && state\.settingsChassis && state\.settingsChassis\.team\) \{\n\s+import\('\.\/screens\/settings\/sections\/team\.js'\)\n\s+\.then\(\(m\) => m\.refreshTeamCaptureState\(state\)\)/);
});

test('wiring: the edition service’s gate reaches the lease manager and STATUS; opening pushes a re-read; disconnect clears it', async () => {
  const { createTeamCaptureWiring } = require('../electron/team/team-capture-wiring');
  let connectArgs = null;
  const tc = {
    teamCaptureFlags: () => ({ enabled: true }),
    configureTeamCapture() {},
    connectLeaseRelay: (a) => { connectArgs = a; return { on: () => () => {}, status: () => ({}) }; },
    disconnectLeaseRelay: async () => true,
  };
  const log = [];
  const handlers = {
    setTeamCaptureLeaseManager() {}, setTeamCapturePartitionSource() {},
    setTeamCaptureGate: (fn) => log.push(fn ? 'gate' : 'gate:null'),
    notifyTeamCaptureChanged: () => log.push('changed'),
  };
  const opens = [];
  const asked = [];
  const se = {
    publishNow() {}, catchUpPartition() {}, resolveArtistId() {}, status: () => ({}),
    captureGate: async (a) => { asked.push(a); return { code: GATE_CODE, self: false, by: 'Alec' }; },
    onCaptureGateOpen: (cb) => { opens.push(cb); return () => log.push('off'); },
  };
  const wiring = createTeamCaptureWiring({ teamCapture: tc, handlers, settleEveryMs: 0 });
  assert.ok(wiring.connect({ serviceEditions: se, status: () => ({}) }, {}));
  assert.equal(typeof connectArgs.gate, 'function', 'the manager is built with the gate');
  assert.deepEqual(await connectArgs.gate({ service: 'spotify', kind: 'capture' }), { code: GATE_CODE, self: false, by: 'Alec' });
  assert.deepEqual(asked, [{ service: 'spotify', kind: 'capture' }]);
  assert.deepEqual(log, ['gate']);
  opens[0]();
  assert.deepEqual(log, ['gate', 'changed'], 'the renderer re-reads the moment it opens');
  await wiring.disconnect();
  assert.ok(log.includes('gate:null') && log.includes('off'));

  // A service without the gate (an older build in tests): no gate, nothing set.
  connectArgs = null;
  const log2 = [];
  const w2 = createTeamCaptureWiring({ teamCapture: tc, handlers: { ...handlers, setTeamCaptureGate: () => log2.push('gate') }, settleEveryMs: 0 });
  w2.connect({ serviceEditions: { publishNow() {}, catchUpPartition() {}, resolveArtistId() {}, status: () => ({}) }, status: () => ({}) }, {});
  assert.equal('gate' in connectArgs, false);
  assert.deepEqual(log2, []);
});
