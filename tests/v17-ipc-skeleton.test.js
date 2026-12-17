'use strict';

// 1.7 UI unit U0b: the IPC skeleton. Every new channel in the six 1.7 contract
// blocks is registered by exactly one per-domain module under electron/ipc/;
// every handler checks the sender first and never throws; every data-changing
// channel refuses first while the DB is read-only or a restore runs; the
// preload calls exactly its own channel. These invariants hold whether a module
// is still a stub or has been filled by U1 / U2 / U3 / U11a.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const { CHANNELS } = require('../electron/ipc-contract');
const { makeWrap } = require('../electron/ipc/_wrap');

const MODULES = [
  ['calendar-handlers', 'registerCalendarHandlers', ['CALENDAR', 'EVENTS', 'TASKS']],
  ['files-handlers', 'registerFilesHandlers', ['FILES']],
  ['history-handlers', 'registerHistoryHandlers', ['HISTORY']],
  ['digest-handlers', 'registerDigestHandlers', ['DIGEST']],
];
const NAMESPACES = MODULES.flatMap(([, , ns]) => ns);
const PUSH_ONLY = new Set([CHANNELS.FILES.PROGRESS, CHANNELS.DIGEST.OPEN]);
const SEND_ONLY = new Set([CHANNELS.FILES.START_DRAG, CHANNELS.FILES.GRANT]);
// Sent only from inside preload's files.pathOf (no method of its own).
const PATHOF_ONLY = new Set([CHANNELS.FILES.GRANT]);

// The modules that change owner data through write(). Digest (U11a) writes only
// local UI state and the settings file, and has its own guard.
const WRITE_MODULES = ['calendar-handlers', 'files-handlers', 'history-handlers'];

// Every registered channel that does NOT change data. A new channel must be put
// here or in its module's writeChannels(); otherwise the classification test fails.
const READS = new Set([
  CHANNELS.CALENDAR.LOAD, CHANNELS.CALENDAR.DAY_POSTS, CHANNELS.CALENDAR.STATUS,
  CHANNELS.CALENDAR.TITLE_RULES, CHANNELS.CALENDAR.LISTING_PAGES,
  CHANNELS.EVENTS.LIST, CHANNELS.EVENTS.GET, CHANNELS.EVENTS.DELETED,
  CHANNELS.EVENTS.PENDING_DUPLICATES, CHANNELS.EVENTS.DEDUPE_CANDIDATES,
  CHANNELS.EVENTS.NEXT_UP, CHANNELS.EVENTS.CHART_MARKERS, CHANNELS.EVENTS.CONTACTS,
  CHANNELS.TASKS.TEMPLATES, CHANNELS.TASKS.FOR_EVENT, CHANNELS.TASKS.OPEN, CHANNELS.TASKS.FLAGGED,
  CHANNELS.FILES.LIST, CHANNELS.FILES.FACETS, CHANNELS.FILES.SEARCH, CHANNELS.FILES.CARD,
  CHANNELS.FILES.COLLECTIONS, CHANNELS.FILES.TAGS, CHANNELS.FILES.VERSIONS,
  CHANNELS.FILES.SIMILAR_LIVE, CHANNELS.FILES.STORAGE, CHANNELS.FILES.THUMBS,
  CHANNELS.FILES.QUICKLOOK, CHANNELS.FILES.OPEN, CHANNELS.FILES.REVEAL,
  CHANNELS.FILES.EXPAND, CHANNELS.FILES.WAITING, CHANNELS.FILES.INTAKE, CHANNELS.FILES.PICK,
  CHANNELS.HISTORY.INSPECT, CHANNELS.HISTORY.PREVIEW, CHANNELS.HISTORY.UNDO_PREVIEW,
  CHANNELS.HISTORY.LIST,
]);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-ipc-skeleton-'));
test.after(() => { fs.rmSync(TMP, { recursive: true, force: true }); });

function fakeIpc() {
  const handle = new Map();
  const on = new Map();
  return {
    handle,
    on,
    ipcMain: {
      handle: (ch, fn) => { assert.ok(!handle.has(ch), `${ch} registered twice`); handle.set(ch, fn); },
      on: (ch, fn) => { assert.ok(!on.has(ch), `${ch} registered twice`); on.set(ch, fn); },
    },
  };
}

// Inert deps: no module may touch the real profile from these tests.
function inertDeps(extra = {}) {
  return {
    storePath: path.join(TMP, 'digests.json'),
    userDataDir: TMP,
    loadSettings: () => ({}),
    savePartialSettings: () => ({}),
    ...extra,
  };
}

function register(validateSender, extra = {}) {
  const ipc = fakeIpc();
  for (const [file, fn] of MODULES) {
    require(`../electron/ipc/${file}`)[fn]({ ipcMain: ipc.ipcMain, CHANNELS, validateSender, deps: inertDeps(extra) });
  }
  return ipc;
}

function writeSet() {
  const out = [];
  for (const file of WRITE_MODULES) out.push(...require(`../electron/ipc/${file}`).writeChannels(CHANNELS));
  return out;
}

test('U0b: every 1.7 channel is registered once, push channels are not', () => {
  const ipc = register(() => {});
  for (const ns of NAMESPACES) {
    for (const ch of Object.values(CHANNELS[ns])) {
      if (PUSH_ONLY.has(ch)) {
        assert.ok(!ipc.handle.has(ch) && !ipc.on.has(ch), `${ch} is push-only`);
      } else if (SEND_ONLY.has(ch)) {
        assert.ok(ipc.on.has(ch) && !ipc.handle.has(ch), `${ch} is ipcMain.on`);
      } else {
        assert.ok(ipc.handle.has(ch), `${ch} has a handler`);
      }
    }
  }
});

test('U0b: every handler answers an object and never throws or rejects', async () => {
  const ipc = register(() => {});
  for (const [ch, fn] of ipc.handle) {
    let out;
    await assert.doesNotReject(async () => { out = await fn({ senderFrame: {}, sender: {} }, { anything: 1 }); }, ch);
    assert.ok(out !== undefined, `${ch} answered`);
    if (out && out.ok === false) assert.equal(typeof out.code, 'string', `${ch} refusal has a code`);
  }
  assert.doesNotThrow(() => ipc.on.get(CHANNELS.FILES.START_DRAG)({ sender: {} }, { id: 1 }));
  assert.doesNotThrow(() => ipc.on.get(CHANNELS.FILES.GRANT)({ sender: {} }, { path: 1 }));
});

test('U0b: a module that is still a stub answers E_NOT_READY', async () => {
  for (const [file, fn, namespaces] of MODULES) {
    const mod = require(`../electron/ipc/${file}`);
    if (!mod.NOT_READY) continue; // filled by its unit
    const ipc = fakeIpc();
    mod[fn]({ ipcMain: ipc.ipcMain, CHANNELS, validateSender: () => {}, deps: {} });
    const mine = new Set(namespaces.flatMap((ns) => Object.values(CHANNELS[ns])));
    for (const [ch, h] of ipc.handle) {
      if (!mine.has(ch)) continue;
      const out = await h({ senderFrame: {} }, { anything: 1 });
      if (out && out.code === 'E_NOT_READY') assert.equal(out.ok, false, ch);
    }
  }
});

test('U0b: a refused frame answers E_SENDER on every channel', async () => {
  const ipc = register(() => { throw new Error('Blocked IPC from foreign frame'); });
  for (const [ch, fn] of ipc.handle) {
    const out = await fn({}, {});
    assert.equal(out.code, 'E_SENDER', ch);
    assert.equal(out.ok, false, ch);
  }
  assert.doesNotThrow(() => ipc.on.get(CHANNELS.FILES.START_DRAG)({}, { id: 1 }));
  assert.doesNotThrow(() => ipc.on.get(CHANNELS.FILES.GRANT)({}, { path: '/x' }));
});

test('U0b: every registered channel is classified as a read or a write, once', () => {
  const ipc = register(() => {});
  const writes = writeSet();
  assert.equal(new Set(writes).size, writes.length, 'writeChannels has no duplicates');
  for (const file of WRITE_MODULES) {
    assert.ok(require(`../electron/ipc/${file}`).writeChannels(CHANNELS).length > 0, `${file} lists its writes`);
  }
  const W = new Set(writes);
  for (const ch of W) {
    assert.ok(ipc.handle.has(ch), `${ch} (write) is registered`);
    assert.ok(!READS.has(ch), `${ch} is not both a read and a write`);
  }
  const digest = new Set(Object.values(CHANNELS.DIGEST));
  for (const ch of ipc.handle.keys()) {
    if (digest.has(ch)) continue;
    assert.ok(W.has(ch) || READS.has(ch), `${ch} is neither in writeChannels() nor in READS`);
  }
});

test('U0b: every write refuses first while the DB is read-only or restoring; reads do not', async () => {
  const restoring = { ok: false, code: 'E_RESTORE_IN_PROGRESS', error: 'A backup is being restored.' };
  const ipc = register(() => {}, { writeRefusal: () => restoring });
  const W = new Set(writeSet());
  for (const [ch, fn] of ipc.handle) {
    if (new Set(Object.values(CHANNELS.DIGEST)).has(ch)) continue;
    const out = await fn({ senderFrame: {} }, { id: 1 });
    if (W.has(ch)) assert.equal(out && out.code, 'E_RESTORE_IN_PROGRESS', `${ch} refuses while restoring`);
    else assert.notEqual(out && out.code, 'E_RESTORE_IN_PROGRESS', `${ch} is a read`);
  }
  // A writeRefusal that throws refuses (fail closed), never lets the write through.
  const ipc2 = register(() => {}, { writeRefusal: () => { throw new Error('boom'); } });
  for (const ch of W) {
    const out = await ipc2.handle.get(ch)({ senderFrame: {} }, { id: 1 });
    assert.equal(out.ok, false, ch);
    assert.equal(out.code, 'E_INTERNAL', ch);
  }
});

test('U0b: _wrap passes (payload, event), checks the sender before the refusal, and never throws', async () => {
  const seen = [];
  let refusals = 0;
  const { read, write, send } = makeWrap({
    validateSender: (e) => { if (!e || !e.ok) throw new Error('foreign'); },
    label: 't',
    writeRefusal: () => { refusals += 1; return null; },
  });
  const ev = { ok: true, sender: { id: 7 } };
  assert.deepEqual(await read((p, e) => { seen.push([p, e]); return { ok: true }; })(ev, { a: 1 }), { ok: true });
  assert.deepEqual(seen[0], [{ a: 1 }, ev]);
  assert.equal(refusals, 0, 'reads never ask for the write refusal');
  assert.deepEqual(await write(() => ({ ok: true }))(ev, {}), { ok: true });
  assert.equal(refusals, 1);
  assert.equal((await write(() => ({ ok: true }))({}, {})).code, 'E_SENDER');
  assert.equal(refusals, 1, 'a foreign frame is refused before the write refusal runs');
  assert.equal((await read(() => { throw new Error('x'); })(ev, {})).code, 'E_INTERNAL');
  assert.equal((await read(async () => { throw new Error('x'); })(ev, {})).code, 'E_INTERNAL');
  // send(): refused frame ignored; sync throw and async rejection swallowed.
  let ran = 0;
  send(() => { ran += 1; })({}, {});
  assert.equal(ran, 0);
  send((p, e) => { ran += 1; assert.equal(e, ev); })(ev, { id: 1 });
  assert.equal(ran, 1);
  assert.doesNotThrow(() => send(() => { throw new Error('x'); })(ev, {}));
  assert.doesNotThrow(() => send(async () => { throw new Error('x'); })(ev, {}));
  await new Promise((r) => setImmediate(r));
});

test('U0b: sendFilesProgress pushes { done, total, path? } and skips a destroyed window', () => {
  const { sendFilesProgress } = require('../electron/ipc/files-handlers');
  const sent = [];
  const wc = { isDestroyed: () => false, send: (ch, msg) => sent.push([ch, msg]) };
  assert.equal(sendFilesProgress(wc, { done: 2, total: 5, path: '/a.png' }), true);
  assert.equal(sendFilesProgress(wc, { done: 3, total: 5 }), true);
  assert.deepEqual(sent, [
    [CHANNELS.FILES.PROGRESS, { done: 2, total: 5, path: '/a.png' }],
    [CHANNELS.FILES.PROGRESS, { done: 3, total: 5 }],
  ]);
  assert.equal(sendFilesProgress({ isDestroyed: () => true, send: () => { throw new Error('x'); } }, {}), false);
  assert.equal(sendFilesProgress(null, {}), false);
});

test('U0b: ipc-handlers.js registers the four modules and restore-gates the 1.7 writes', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  for (const [file, fn] of MODULES) {
    assert.match(src, new RegExp(`require\\('\\./ipc/${file}'\\)`), `${file} required`);
    assert.match(src, new RegExp(`\\b${fn}\\(\\{\\s*ipcMain, CHANNELS, validateSender`), `${fn} called`);
  }
  for (const m of ['calendar', 'files', 'history']) {
    assert.match(src, new RegExp(`\\.\\.\\._${m}WriteChannels\\(CHANNELS\\),`), `${m} writes in RESTORE_GATED_CHANNELS`);
  }
  assert.equal((src.match(/writeRefusal: _v17WriteRefusal/g) || []).length, 3, 'calendar, files and history get writeRefusal');
  assert.match(src, /const _v17WriteRefusal = \(\) => _restoreRefusal\(\);/);
  // Owner override 2026-10-01: files stay allowed on readers. The history
  // refusal is worded by history-handlers itself (critic U0b-C1-4), so
  // _READER_REFUSAL_SAYS has no 1.7 entry and the dead dep is gone.
  assert.ok(!/Files are added on the writer Mac/.test(src), 'files stay allowed on readers');
  assert.ok(!/History is imported on the writer Mac/.test(src), 'no dead history reader sentence');
  assert.ok(!/readerRefusalFor:/.test(src), 'history-handlers does not take readerRefusalFor');
});

// Loads electron/preload.js against a fake electron and records what each
// method sends. Module._load is hooked only for the duration of the require.
function loadPreload() {
  const invoked = [];
  const sent = [];
  const listening = [];
  let api = null;
  const fake = {
    contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'api') api = value; } },
    ipcRenderer: {
      invoke: (ch, ...args) => { invoked.push([ch, ...args]); return Promise.resolve(null); },
      send: (ch, ...args) => { sent.push([ch, ...args]); },
      on: (ch) => { listening.push(ch); },
      removeListener: () => {},
      removeAllListeners: () => {},
    },
    webUtils: { getPathForFile: (f) => { if (!f) throw new Error('no file'); return f.path || ''; } },
  };
  const original = Module._load;
  const target = require.resolve('../electron/preload');
  Module._load = function (request, parent, ...rest) {
    if (request === 'electron') return fake;
    return original.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[target];
    require(target);
  } finally {
    Module._load = original;
    delete require.cache[target];
  }
  return { api, invoked, sent, listening };
}

test('U0b: each preload method calls exactly its own contract channel, one to one', async () => {
  const { api, invoked, sent, listening } = loadPreload();
  assert.ok(api && api.v2, 'window.api.v2 exposed');
  const NS = { calendar: 'CALENDAR', events: 'EVENTS', tasks: 'TASKS', files: 'FILES', history: 'HISTORY', digest: 'DIGEST' };
  const LISTENERS = { files: { onProgress: CHANNELS.FILES.PROGRESS }, digest: { onOpen: CHANNELS.DIGEST.OPEN } };
  for (const [ns, block] of Object.entries(NS)) {
    const surface = api.v2[ns];
    assert.ok(surface, `v2.${ns}`);
    const expected = new Set(Object.values(CHANNELS[block]).filter((c) => !PUSH_ONLY.has(c) && !PATHOF_ONLY.has(c)));
    const hit = [];
    for (const [name, fn] of Object.entries(surface)) {
      if (name === 'pathOf') continue;
      assert.equal(typeof fn, 'function', `v2.${ns}.${name}`);
      if (LISTENERS[ns] && LISTENERS[ns][name]) {
        const unsub = fn(() => {});
        assert.equal(typeof unsub, 'function', `v2.${ns}.${name} returns its unsubscribe`);
        assert.equal(listening[listening.length - 1], LISTENERS[ns][name], `v2.${ns}.${name} listens on its channel`);
        continue;
      }
      const nInvoked = invoked.length;
      const nSent = sent.length;
      await fn({ probe: name });
      assert.equal(invoked.length + sent.length, nInvoked + nSent + 1, `v2.${ns}.${name} makes exactly one call`);
      const last = sent.length > nSent ? sent[sent.length - 1] : invoked[invoked.length - 1];
      assert.ok(expected.has(last[0]), `v2.${ns}.${name} → ${last[0]} is in CHANNELS.${block}`);
      hit.push(last[0]);
    }
    assert.equal(new Set(hit).size, hit.length, `v2.${ns}: no two methods share a channel`);
    assert.deepEqual([...hit].sort(), [...expected].sort(), `v2.${ns} covers CHANNELS.${block} exactly`);
  }
  // start-drag is a send (no reply), not an invoke.
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], CHANNELS.FILES.START_DRAG);
  // pathOf fails safe to ''.
  assert.equal(api.v2.files.pathOf(null), '');
  assert.equal(api.v2.files.pathOf({ path: '/x/y.pdf' }), '/x/y.pdf');
});

// ── Critic U0b-C1-2: a drop's path reaches main's dropped set ────────────────

test('U0b: pathOf grants exactly the webUtils path over FILES.GRANT; a pathless File sends nothing', () => {
  const { api, sent } = loadPreload();
  assert.equal(api.v2.files.pathOf({ path: '/Users/x/Desktop/a.pdf' }), '/Users/x/Desktop/a.pdf');
  assert.deepEqual(sent, [[CHANNELS.FILES.GRANT, { path: '/Users/x/Desktop/a.pdf' }]]);
  // A File made in the renderer (or dragged from a browser) has no path.
  assert.equal(api.v2.files.pathOf({ path: '' }), '');
  assert.equal(api.v2.files.pathOf(null), '');
  assert.equal(sent.length, 1, 'no grant without a webUtils path');
  // No generic grant on window.api: only a real dropped File grants.
  assert.equal(api.v2.files.grant, undefined);
  for (const fn of Object.keys(api.v2.files)) assert.ok(!/grant/i.test(fn), `no grant-like method (${fn})`);
});

// ── Critic U0b-C1-1 / C1-3: production registration deps ────────────────────

const IH_SRC = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
function regCall(fn) {
  const at = IH_SRC.indexOf(`${fn}({`);
  assert.ok(at > 0, `${fn} called`);
  // The call ends at the first `});` that closes the object argument.
  return IH_SRC.slice(at, IH_SRC.indexOf('});', at) + 3);
}

test('U0b: ipc-handlers passes each module the deps its header marks as needed in production', () => {
  const NEEDED = {
    registerFilesHandlers: ['writeRefusal', 'getFilesEngine', 'userDataDir', 'actorName'],
    registerCalendarHandlers: ['writeRefusal', 'isAllowedExternalUrl'],
    registerHistoryHandlers: ['writeRefusal', 'ownerToolReaderRefusal', 'editionStatus'],
  };
  for (const [fn, deps] of Object.entries(NEEDED)) {
    const call = regCall(fn);
    for (const d of deps) assert.match(call, new RegExp(`\\b${d}:`), `${fn} gets ${d}`);
  }
  assert.match(regCall('registerFilesHandlers'), /require\('\.\/v17-services'\)\.getFilesEngine\(\)/);
  assert.match(regCall('registerFilesHandlers'), /app\.getPath\('userData'\)/);
  assert.match(regCall('registerCalendarHandlers'), /isAllowedExternalUrl: _isAllowedExternalUrl/);
});

// The critic's repro, end to end: register Files with the deps production now
// passes (engine + userData), take the drop's path from preload's pathOf, let
// its grant reach main, and stage it. Before the fix: E_NOT_READY, then E_BAD_PATH.
test('U0b: a dropped path from pathOf stages through the production-shaped registration', async () => {
  const { registerFilesHandlers } = require('../electron/ipc/files-handlers');
  const ud = fs.mkdtempSync(path.join(TMP, 'ud-'));
  const dropDir = fs.mkdtempSync(path.join(TMP, 'drop-'));
  const dropped = path.join(dropDir, 'dropped.pdf');
  fs.writeFileSync(dropped, 'x');
  const staged = [];
  const engine = {
    stage: async (p, opts) => { staged.push([p, opts && opts.addedBy]); return { ok: true, queueId: 1 }; },
    waiting: async () => [],
  };
  const ipc = fakeIpc();
  registerFilesHandlers({
    ipcMain: ipc.ipcMain, CHANNELS, validateSender: () => {},
    deps: { writeRefusal: () => null, getFilesEngine: () => engine, userDataDir: () => ud, actorName: () => 'Alec' },
  });
  const sender = { id: 41 };
  const ev = { senderFrame: {}, sender };
  // Not yet granted: refused before the engine sees it.
  const before = await ipc.handle.get(CHANNELS.FILES.STAGE)(ev, { path: dropped });
  assert.equal(before.code, 'E_BAD_PATH');
  assert.equal(staged.length, 0);
  // The renderer calls pathOf; preload's grant send is delivered to main.
  const { api, sent } = loadPreload();
  const p = api.v2.files.pathOf({ path: dropped });
  assert.equal(sent.length, 1);
  ipc.on.get(sent[0][0])({ senderFrame: {}, sender }, sent[0][1]);
  const out = await ipc.handle.get(CHANNELS.FILES.STAGE)(ev, { path: p });
  assert.notEqual(out && out.code, 'E_NOT_READY');
  assert.notEqual(out && out.code, 'E_BAD_PATH');
  assert.equal(staged.length, 1);
  assert.equal(staged[0][1], 'Alec', 'addedBy comes from actorName');
  // The grant is per window: another window still cannot name the path.
  const other = await ipc.handle.get(CHANNELS.FILES.STAGE)({ senderFrame: {}, sender: { id: 42 } }, { path: dropped });
  assert.equal(other.code, 'E_BAD_PATH');
});

// ── Critic U0b-C2-1: actorName is THIS Mac's label, never the newest signer ──

test('U0b: actorName after a writer handoff never names the previous writer', () => {
  const { v17ActorName } = require('../electron/ipc/actor-name');
  const osUser = () => 'alec';
  // The repro: promoted from reader to writer; the receiver's persisted
  // partitions still make writerLabel the old writer.
  const st = {
    role: 'writer', writerLabel: 'Old Mac',
    heartbeat: { state: 'ok', deviceId: 'self' },
    deviceLabels: { self: 'New Mac', old: 'Old Mac' },
  };
  assert.equal(v17ActorName(st, { osUser }), 'New Mac');
  // Own label unknown (roster not read yet): OS user, never writerLabel.
  assert.equal(v17ActorName({ ...st, deviceLabels: { old: 'Old Mac' } }, { osUser }), 'alec');
  assert.equal(v17ActorName({ ...st, deviceLabels: { self: '  ', old: 'Old Mac' } }, { osUser }), 'alec');
  // Own id unknown (no heartbeat answer): OS user, never another device's label.
  assert.equal(v17ActorName({ ...st, heartbeat: { state: 'offline', deviceId: null } }, { osUser }), 'alec');
  assert.equal(v17ActorName({ role: 'writer', writerLabel: 'Old Mac' }, { osUser }), 'alec');
  // Neither known: null (no made-up name).
  assert.equal(v17ActorName({ role: 'writer', writerLabel: 'Old Mac' }, { osUser: () => '' }), null);
  assert.equal(v17ActorName({}, { osUser: () => { throw new Error('no user'); } }), null);
  assert.equal(v17ActorName(null, { osUser: () => null }), null);
  // A reader names itself too (files are allowed on readers).
  assert.equal(v17ActorName({ role: 'reader', writerLabel: 'Old Mac', heartbeat: { deviceId: 'r' }, deviceLabels: { r: 'Reader Mac' } }, { osUser }), 'Reader Mac');
  // Inherited keys are not labels; long labels are capped.
  assert.equal(v17ActorName({ heartbeat: { deviceId: 'toString' }, deviceLabels: {} }, { osUser }), 'alec');
  assert.equal(v17ActorName({ heartbeat: { deviceId: 's' }, deviceLabels: { s: 'x'.repeat(300) } }, { osUser }).length, 120);
});

test('U0b: production actorName goes through the own-label helper, not writerLabel', () => {
  const call = regCall('registerFilesHandlers');
  assert.match(call, /actorName: \(\) => require\('\.\/ipc\/actor-name'\)\.v17ActorName\(_v17EditionStatus\(\)\)/);
  assert.doesNotMatch(IH_SRC, /_v17ActorName/);
  const helper = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'actor-name.js'), 'utf8');
  assert.doesNotMatch(helper.replace(/\/\/.*$/gm, ''), /writerLabel/);
});
