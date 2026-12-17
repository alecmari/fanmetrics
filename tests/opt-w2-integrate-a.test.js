'use strict';

// W2 integration round, integrator A (2026-09-27 optimize-16).
// Pins the cross-unit wiring applied in shared files:
//   - Meeting Mode imports gone; Present registered through the screens barrel
//   - u210: the roster block is built only when `{ roster: true }` is asked
//   - u25 A: chart-kernel `interpolation: 'step'` (step-after, gaps still break)
//   - u25 B/C: playlisting stats.history, row.relativeAge, row.movedFrom
//   - u25 D: loadReleaseSources byPeriod + capturedAt (additive)
//   - u25 E: reassignPitchRows records payload_json.movedFrom; moving back clears it
//   - u25 F: app.js contextmenu listener dispatches data-context-action
//   - u211: validate.js menuBarCaptures is a strict boolean key
//   - u28: report-adapter passes `exists` / `temporary`

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w2-integrate-a-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* optional */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPlaylisting } = require('../electron/v2/read-models/playlisting-read-model');
const { loadReleaseSources } = require('../electron/v2/read-models/discography-read-model');
const { reassignPitchRows } = require('../electron/v2/write-models/data-fixes');
const { validateSettingsPatch } = require('../electron/shared/validate');

let n = 0;
function freshDb() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `t-${n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-09-01T12:00:00.000Z';
function addAccount(db, id) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(id, id, NOW, NOW);
}
function addPitch(db, accountId, { platform = 'submithub', status = 'pending', track = 'Song', curator = 'Cur', pitched = null, resolved = null, payload = '{}' } = {}) {
  const r = db.prepare(`INSERT INTO pitch_submissions
      (account_id, platform_key, status, curator_name, track_title, date_pitched, date_resolved, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(accountId, platform, status, curator, track, pitched, resolved, payload);
  return Number(r.lastInsertRowid);
}
function findDeep(o, pred, seen = new Set()) {
  if (!o || typeof o !== 'object' || seen.has(o)) return null;
  seen.add(o);
  if (pred(o)) return o;
  for (const k of Object.keys(o)) { const f = findDeep(o[k], pred, seen); if (f) return f; }
  return null;
}

// ── shell wiring ────────────────────────────────────────────────────────────

test('Meeting Mode is no longer imported; Present registers through the screens barrel', () => {
  const app = read('renderer/social/app.js');
  assert.doesNotMatch(app, /screens\/meeting\//, 'app.js imports nothing from screens/meeting');
  assert.doesNotMatch(app, /handleMeetingKey|renderMeetingMode|buildMeetingVM/);
  const barrel = read('renderer/social/screens/index.js');
  assert.doesNotMatch(barrel, /import '\.\/meeting\/index\.js'/);
  assert.match(barrel, /import '\.\/present\/index\.js';/);
  assert.match(read('renderer/social/core/nav-index.js'), /id: 'cmd-present'[\s\S]{0,200}route: 'present'/);
});

test('u25 F: one contextmenu listener dispatches data-context-action through the registry, reader-gated', () => {
  const app = read('renderer/social/app.js');
  const i = app.indexOf("document.addEventListener('contextmenu'");
  assert.ok(i > 0, 'listener installed in bindEvents');
  const body = app.slice(i, i + 700);
  assert.match(body, /closest\('\[data-context-action\]'\)/);
  assert.match(body, /isRefusedForReader\(state\.collectRole, host\)/);
  assert.match(body, /getRegisteredAction\(host\.dataset\.contextAction, state\.route\)/);
  assert.match(body, /fn\(host, state, 'contextmenu', event\)/);
  // The native menu is only suppressed once a registered action takes it.
  assert.ok(body.indexOf('if (!fn) return;') < body.indexOf('event.preventDefault()'));
});

test('u2a1: the About card is installed once at boot and owns Escape while open', () => {
  const app = read('renderer/social/app.js');
  assert.match(app, /import \{ installAboutCard \} from '\.\/components\/about-card\.js';/);
  assert.equal((app.match(/installAboutCard\(\{/g) || []).length, 1);
  assert.match(app, /event\.key === 'Escape' && _aboutCard && _aboutCard\.isOpen\(\)\) return;/);
});

// ── u210 · roster only when asked ───────────────────────────────────────────

test('u210: IPC forwards only { roster: true }; preload sends nothing else', () => {
  assert.match(read('electron/ipc-handlers.js'), /WORKSPACE_LOAD, \(event, opts\) =>[\s\S]{0,400}loadWorkspace\(\{ roster: !!\(opts && opts\.roster === true\) \}\)/);
  assert.match(read('electron/preload.js'), /load: \(opts\)\s+=> \(opts && opts\.roster === true \? ipcRenderer\.invoke\(C\.V2\.WORKSPACE_LOAD, \{ roster: true \}\) : ipcRenderer\.invoke\(C\.V2\.WORKSPACE_LOAD\)\)/);
});

// ── u25 A · kernel step interpolation ───────────────────────────────────────

test('u25 A: interpolation "step" draws step-after paths, keeps a dot per special point, and the gap still breaks the line', async () => {
  const K = await import(pathToFileURL(path.join(ROOT, 'renderer/social/components/chart-kernel.js')).href);
  const pts = [
    { t: '2026-06-01', v: 50, special: true },
    { t: '2026-06-05', v: 46, special: true },
    { t: '2026-06-09', v: 60, special: true },
    // > join distance later: a hatched gap, no line across it
    { t: '2026-08-20', v: 70, special: true },
    { t: '2026-08-24', v: 72, special: true },
  ];
  const base = { id: 'dp', label: 'Approved', metricKind: 'cumulative', points: pts };
  assert.equal(K.defineSeries(base).interpolation, 'linear', 'default is linear');
  const s = K.defineSeries({ ...base, interpolation: 'step' });
  assert.equal(s.interpolation, 'step');
  const plan = K.planSeries(s);
  assert.equal(plan.held, true);
  assert.ok(plan.runs.length >= 2, 'the long gap splits the runs');
  assert.ok(plan.gapPlan.gaps.length >= 1, 'the gap is still a gap');
  const html = K.renderChart([{ ...base, interpolation: 'step' }], { width: 880, height: 120 });
  const paths = Array.from(html.matchAll(/<path d="(M[^"]+)" fill="none" stroke="[^"]+" stroke-width="2"/g)).map((m) => m[1]);
  assert.ok(paths.length >= 2, 'one path per run');
  for (const d of paths) {
    assert.doesNotMatch(d, /L/, 'no diagonal joins in a step series');
    assert.match(d, /H[-\d.]+V[-\d.]+/, 'horizontal then vertical (step-after)');
  }
  assert.match(html, /Each reading holds until the next capture/);
  assert.match(html, /hatch/, 'gap band stays hatched');
  const lin = K.renderChart([base], { width: 880, height: 120 });
  assert.doesNotMatch(lin, /Each reading holds until the next capture/);
});

// ── u25 B/C · playlisting read model ────────────────────────────────────────

test('u25 B/C: stats.history lists every Daily Playlists snapshot; SubmitHub relative ages and movedFrom pass through', () => {
  const db = freshDb();
  addAccount(db, 'acc-a');
  const ins = db.prepare(`INSERT INTO stream_imports (id, account_id, service, source_file, file_hash, row_count, error_count, payload_json, created_at)
    VALUES (?, 'acc-a', 'dailyplaylists', 'x', ?, 1, 0, ?, ?)`);
  ins.run('si-1', 'h1', JSON.stringify({ dpHeaderStats: { submissions: 200, approved: 46, pending: 3 } }), '2026-06-15T10:00:00Z');
  ins.run('si-2', 'h2', JSON.stringify({ dpHeaderStats: { submissions: 216, approved: 60 } }), '2026-07-16T10:00:00Z');
  addPitch(db, 'acc-a', { platform: 'dailyplaylists', status: 'approved', pitched: '2026-06-01', resolved: '2026-06-01' });
  const aged = addPitch(db, 'acc-a', { platform: 'submithub', status: 'pending', resolved: '4 months ago' });
  const dated = addPitch(db, 'acc-a', { platform: 'submithub', status: 'pending', track: 'Other', curator: 'Two', resolved: '2026-06-01' });
  const moved = addPitch(db, 'acc-a', { platform: 'submithub', status: 'declined', track: 'Moved', curator: 'Three', resolved: '2026-06-02',
    payload: JSON.stringify({ movedFrom: { accountId: 'acc-b', at: '2026-09-25T00:00:00Z' } }) });

  const vm = loadPlaylisting('acc-a');
  const dp = findDeep(vm, (o) => o.kind === 'dailyplaylists' && Array.isArray(o.history));
  assert.ok(dp, 'dailyplaylists stats carry history');
  assert.deepEqual(dp.history.map((h) => [h.capturedAt, h.submissions, h.approved, h.pending]), [
    ['2026-06-15T10:00:00Z', 200, 46, 3],
    ['2026-07-16T10:00:00Z', 216, 60, null], // absent stays null, never 0
  ]);
  const byId = new Map(vm.submissions.map((r) => [r.id, r]));
  assert.equal(byId.get(aged).relativeAge, '4 months ago');
  assert.equal(byId.get(aged).dateResolved, null, 'still never a decision date');
  assert.equal(byId.get(dated).relativeAge, null, 'an ISO date is not a relative age');
  assert.deepEqual(byId.get(moved).movedFrom, { accountId: 'acc-b', at: '2026-09-25T00:00:00Z' });
  assert.equal(byId.get(dated).movedFrom, null);
});

// ── u25 D · release sources by period ──────────────────────────────────────

test('u25 D: loadReleaseSources adds byPeriod + capturedAt; the lifetime pick is unchanged', () => {
  const db = freshDb();
  addAccount(db, 'acc-r');
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES ('rel-1', 'acc-r', 'Song', 'single', '2026-01-01', 'title:song', '{}', ?, ?)`).run(NOW, NOW);
  const ins = db.prepare(`INSERT INTO release_sources
      (account_id, release_id, platform_key, captured_at, period, kind, ref, name, category, source_type, pct, streams, source, payload_json)
    VALUES ('acc-r', 'rel-1', 'pandora', '2026-08-23', ?, 'source', ?, ?, 'ALGORITHMIC', 'Station', NULL, ?, 'fixture', '{}')`);
  ins.run('lifetime', 'l:a', 'Station A', 900);
  ins.run('lifetime', 'l:b', 'Station B', 500);
  ins.run('l365', 'y:a', 'Station A', 300);
  ins.run('l365', 'y:c', 'Station C', 400);
  const vm = loadReleaseSources('acc-r', 'rel-1');
  assert.equal(vm.available, true);
  assert.equal(vm.period, 'lifetime');
  assert.equal(vm.capturedAt, '2026-08-23');
  assert.deepEqual(Object.keys(vm.byPeriod).sort(), ['l365', 'lifetime']);
  assert.deepEqual(vm.byPeriod.l365.topSources.map((s) => [s.name, s.streams]), [['Station C', 400], ['Station A', 300]]);
  assert.deepEqual(vm.topSources.map((s) => s.name), ['Station A', 'Station B']);
});

// ── u25 E · durable original owner ──────────────────────────────────────────

test('u25 E: reassignPitchRows writes movedFrom on the row; moving it back clears it; other payload keys survive', async () => {
  const db = freshDb();
  addAccount(db, 'acc-kit');
  addAccount(db, 'acc-mel');
  const id = addPitch(db, 'acc-kit', { platform: 'groover', status: 'approved', resolved: '2026-06-01', payload: JSON.stringify({ listenSeconds: 42 }) });
  const blank = addPitch(db, 'acc-kit', { platform: 'groover', status: 'approved', track: 'B', curator: 'X', resolved: '2026-06-01', payload: '' });

  const r1 = await reassignPitchRows({ fromAccountId: 'acc-kit', toAccountId: 'acc-mel', pitchIds: [id, blank] });
  assert.equal(r1.ok, true);
  assert.equal(r1.moved, 2);
  const p1 = JSON.parse(getDb().prepare('SELECT payload_json FROM pitch_submissions WHERE id = ?').get(id).payload_json);
  assert.equal(p1.listenSeconds, 42);
  assert.equal(p1.movedFrom.accountId, 'acc-kit');
  assert.match(p1.movedFrom.at, /^\d{4}-\d{2}-\d{2}T/);
  const p2 = JSON.parse(getDb().prepare('SELECT payload_json FROM pitch_submissions WHERE id = ?').get(blank).payload_json);
  assert.equal(p2.movedFrom.accountId, 'acc-kit');

  // Undo: back to the recorded origin clears the record.
  const r2 = await reassignPitchRows({ fromAccountId: 'acc-mel', toAccountId: 'acc-kit', pitchIds: [id] });
  assert.equal(r2.ok, true);
  const p3 = JSON.parse(getDb().prepare('SELECT payload_json FROM pitch_submissions WHERE id = ?').get(id).payload_json);
  assert.equal('movedFrom' in p3, false);
  assert.equal(p3.listenSeconds, 42);
});

// ── u211 · menuBarCaptures ──────────────────────────────────────────────────

test('u211: menuBarCaptures is an allowed, strictly boolean settings key; the switch is writer-only', () => {
  assert.deepEqual(validateSettingsPatch({ menuBarCaptures: false }), { menuBarCaptures: false });
  assert.throws(() => validateSettingsPatch({ menuBarCaptures: 'false' }), /boolean/);
  const general = read('renderer/social/screens/settings/pages/general.js');
  assert.match(general, /writerOnly\(c, menuBarCapturesRow\(vm\)\)/);
  assert.match(read('renderer/social/screens/settings/sections/diagnostics.js'), /'sn-toggle-menubar-captures'[\s\S]{0,300}menuBarCaptures: s\.menuBarCaptures === false/);
});

// ── u28 · recent exports existence ─────────────────────────────────────────

test('u28: recent exports carry exists (null when unreported) and temporary', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'renderer/social/adapters/report-adapter.js')).href);
  const prev = globalThis.window;
  globalThis.window = { api: { v2: { exportHistory: { list: async () => ({ exports: [
    { id: 'a', kind: 'k', format: 'pdf', filePath: '/x.pdf', createdAt: NOW, exists: false, temporary: true },
    { id: 'b', kind: 'k', format: 'pdf', filePath: '/y.pdf', createdAt: NOW },
  ] }) } } } };
  try {
    const vm = await mod.loadRecentExportsVM('acc');
    assert.equal(vm.exports[0].exists, false);
    assert.equal(vm.exports[0].temporary, true);
    assert.equal(vm.exports[1].exists, null, 'not reported is not "missing"');
    assert.equal(vm.exports[1].temporary, false);
  } finally {
    if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
  }
});

// ── kernel point callout (for integrator C) ────────────────────────────────

test('kernel callout: a point callout is escaped, drawn once, and clamped inside the plot', async () => {
  const K = await import(pathToFileURL(path.join(ROOT, 'renderer/social/components/chart-kernel.js')).href);
  const s = K.defineSeries({ id: 'c', metricKind: 'cumulative', points: [
    { t: '2026-06-01', v: 46, special: true, callout: '  Lowest: 46 <approved> on Jun 1 ' },
    { t: '2026-06-05', v: 60, special: true },
    { t: '2026-06-09', v: 61, special: true, callout: '   ' },
  ] });
  assert.equal(s.points[0].callout, 'Lowest: 46 <approved> on Jun 1');
  assert.equal(s.points[2].callout, null, 'blank callouts are dropped');
  const html = K.renderChart([{ id: 'c', metricKind: 'cumulative', interpolation: 'step', points: [
    { t: '2026-06-01', v: 46, special: true, callout: 'Lowest: 46 <approved> on Jun 1' },
    { t: '2026-06-05', v: 60, special: true },
  ] }], { width: 880, height: 120 });
  const m = html.match(/<text class="ck-callout" x="([-\d.]+)" y="([-\d.]+)" text-anchor="middle"[^>]*>([^<]*)<\/text>/g) || [];
  assert.equal(m.length, 1);
  assert.match(m[0], /Lowest: 46 &lt;approved&gt; on Jun 1/);
  const x = Number(m[0].match(/x="([-\d.]+)"/)[1]);
  assert.ok(x > 0 && x < 880, 'inside the plot width');
  assert.ok(x > 40, 'a first-point callout is pushed right of the left edge, not centred on it');
});
