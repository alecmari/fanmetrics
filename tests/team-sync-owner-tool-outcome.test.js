// Review 8 (server-first owner tools):
//   F1  every team/bundle-run call in the app uses ONE deps object carrying
//       replay + quiesce + onApplied (ipc-handlers _bundleDeps);
//   F2  the renderer says what an owner tool really did -- sent and waiting,
//       on the team server but not here yet, not shared -- and offers Undo
//       only once the change applied on this Mac.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'renderer/social/adapters/owner-tool-outcome.js')).href);
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('F2 adapter: shared -> the done sentence with Undo; unknown -> waiting words, no Undo', async () => {
  const { ownerToolOutcome, OWNER_TOOL_WORDS } = await load();
  const shared = ownerToolOutcome({ ok: true, share: 'shared', shared: true, undoToken: 'aaaaaaaaaaaa' }, { done: 'Merged A into B.' });
  assert.deepEqual(shared, { tone: 'success', text: 'Merged A into B.', undo: true, applied: true });
  const noTeam = ownerToolOutcome({ ok: true, undoToken: 'aaaaaaaaaaaa' }, { done: 'Moved.' });
  assert.equal(noTeam.undo, true);
  const unknown = ownerToolOutcome({ ok: true, share: 'unknown', applied: false, undoable: false }, { done: 'Merged A into B.' });
  assert.deepEqual(unknown, { tone: 'info', text: 'Sent — waiting for the team server to confirm. Nothing changed on this Mac yet.', undo: false, applied: false });
  assert.equal(unknown.text, OWNER_TOOL_WORDS.unknown);
  // A token that slipped through never makes Undo appear while not applied.
  assert.equal(ownerToolOutcome({ ok: true, share: 'unknown', applied: false, undoToken: 'aaaaaaaaaaaa' }).undo, false);
});

test('F2 adapter: apply_failed -> on the team server, not on this Mac yet, will retry; a full disk says so', async () => {
  const { ownerToolOutcome } = await load();
  const af = ownerToolOutcome({ ok: true, share: 'unknown', applied: false, applyFailed: true, shareCode: 'E_EDITION_APPLY' }, { done: 'x' });
  assert.equal(af.tone, 'warn');
  assert.equal(af.undo, false);
  assert.match(af.text, /on the team server but not on this Mac yet/);
  assert.match(af.text, /try again/);
  const disk = ownerToolOutcome({ ok: true, share: 'unknown', applied: false, applyFailed: true, shareCode: 'E_BUNDLE_DISK' });
  assert.equal(disk.text, 'Not enough disk space to finish — free up space; your teammates already have this change.');
  assert.equal(disk.undo, false);
});

test('F2 adapter: refused -> "Not shared — nothing changed."; shared without Undo says so', async () => {
  const { ownerToolOutcome } = await load();
  const ref = ownerToolOutcome({ ok: false, share: 'not_shared', nothingChanged: true, code: 'E_BUNDLE_STALE', error: 'Merging artists was not shared: a teammate shared newer numbers first. Nothing changed on this computer. Not shared — nothing changed.' });
  assert.equal(ref.tone, 'error');
  assert.equal(ref.undo, false);
  assert.match(ref.text, /Not shared — nothing changed/);
  const bare = ownerToolOutcome({ ok: false, share: 'not_shared' });
  assert.equal(bare.text, 'Not shared — nothing changed.');
  const noUndo = ownerToolOutcome({ ok: true, share: 'shared', undoable: false }, { done: 'Merged A into B.' });
  assert.equal(noUndo.undo, false);
  assert.match(noUndo.text, /^Merged A into B\. This change can’t be undone with Undo\.$/);
  // Values stay text: the toast renders with textContent; the adapter never builds markup.
  const odd = ownerToolOutcome({ ok: true, share: 'shared', undoToken: 'aaaaaaaaaaaa' }, { done: 'Merged <img src=x> into B.' });
  assert.equal(odd.text, 'Merged <img src=x> into B.');
  assert.doesNotMatch(src('renderer/social/core/toast.js'), /body\.innerHTML/);
});

test('F2 call sites: merge, move and pitch move read the outcome; no unconditional Undo toast', () => {
  const aw = src('renderer/social/overlays/artist-window-actions.js');
  assert.match(aw, /import \{ ownerToolOutcome \} from '\.\.\/adapters\/owner-tool-outcome\.js'/);
  assert.doesNotMatch(aw, /_undoToast\(`Merged/);
  assert.doesNotMatch(aw, /_undoToast\(`Moved/);
  assert.match(aw, /_toolOutcomeToast\(res, `Merged/);
  assert.match(aw, /_toolOutcomeToast\(res, `Moved/);
  const ph = src('renderer/social/screens/music/pitching/handlers.js');
  assert.match(ph, /ownerToolOutcome\(result, \{ done: `Moved to/);
  assert.doesNotMatch(ph, /showToast\('success', `Moved to \$\{toArtistName\}\.`/);
  assert.match(ph, /o\.applied && result\.undoable !== false/);
  // IPC: an unconfirmed change carries no Undo token.
  const ipc = src('electron/ipc-handlers.js');
  assert.match(ipc, /if \(r\.share === 'unknown'\) \{\s*out\.applied = false;[\s\S]{0,200}delete out\.undoToken;/);
  assert.match(ipc, /if \(r\.applyFailed\) out\.applyFailed = true;/);
});

test('F1: the app has ONE bundle-run deps object (replay, quiesce, onApplied) and every call uses it', () => {
  const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-owner-tool-deps-'));
  const stub = (spec, exports) => {
    const r = require.resolve(spec, { paths: [path.join(ROOT, 'electron'), ROOT] });
    require.cache[r] = { id: r, filename: r, loaded: true, exports };
  };
  stub('electron-log', { info() {}, warn() {}, error() {}, debug() {} });
  stub('electron', {
    ipcMain: { handle() {}, on() {}, removeAllListeners() {}, removeHandler() {} },
    BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
    shell: { openExternal: async () => {}, openPath: async () => '' },
    app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0', isPackaged: false, on() {}, whenReady: () => Promise.resolve() },
    dialog: {}, contextBridge: { exposeInMainWorld() {} }, ipcRenderer: { invoke() {}, on() {} }, powerSaveBlocker: null,
  });
  try {
    const H = require('../electron/ipc-handlers');
    const d = H._bundleDeps();
    assert.equal(d.replay, require('../electron/team/owner-tools').REPLAY);
    for (const k of ['merge', 'move', 'undo', 'pitch_move']) assert.equal(typeof d.replay[k], 'function', k);
    assert.equal(typeof d.quiesce, 'function');
    assert.equal(typeof d.onApplied, 'function');
    assert.equal(typeof d.nameOf, 'function');
  } finally { fs.rmSync(TEST_BASE, { recursive: true, force: true }); }
  const ipc = src('electron/ipc-handlers.js');
  const runs = ipc.match(/runBundle\(\{[\s\S]*?\}, ([^)]*)\)/g) || [];
  assert.ok(runs.length >= 1, 'runBundle is called');
  for (const r of runs) assert.match(r, /\}, _bundleDeps\(\)$/, `runBundle with the shared deps: ${r.slice(-60)}`);
  assert.match(ipc, /bundleDeps: _bundleDeps,/, 'the settle tick uses the same deps');
  assert.doesNotMatch(ipc, /resumeBundle\(/, 'no other resume call in ipc-handlers');
});
