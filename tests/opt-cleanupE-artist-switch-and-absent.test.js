// 2026-09-24 optimize-16 · Cleanup E regressions.
//
//  1. select-artist always closes the chrome's #wsmenu — picking the artist
//     that is ALREADY active used to return early with the menu still open.
//  2. The dead 'creative-model-uninstall' branch is gone (nothing renders it).
//  3. formatFullNumber: absent ≠ zero — null/undefined/''/NaN → '—', 0 → '0'.
//  4. Content's ⓘ popover context is cleared at the START of an artist switch,
//     so an ⓘ opened mid-switch cannot describe the previous artist.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');

test('select-artist closes the chrome menu before the same-artist no-op return', () => {
  const start = APP_JS.indexOf("if (action === 'select-artist')");
  assert.ok(start >= 0, 'select-artist handler found');
  const body = APP_JS.slice(start, start + 1600);
  const close = body.indexOf('closeChromePops()');
  const sameReturn = body.indexOf('if (nextId === state.activeArtistId)');
  assert.ok(close > 0, 'select-artist calls closeChromePops()');
  assert.ok(sameReturn > close, 'the menu closes BEFORE the same-artist early return');
  // The same-artist path stays a no-op: nothing between its guard and its
  // return reloads or re-renders.
  const sameBlock = body.slice(sameReturn, body.indexOf('return;', sameReturn));
  assert.doesNotMatch(sameBlock, /render|load|refresh/i, 'no reload/refetch for the already-active artist');
  assert.match(APP_JS, /import \{ initChromeShell, closeChromePops \} from '\.\/layout\/chrome-actions\.js';/);
});

test("the dead 'creative-model-uninstall' branch is removed and nothing renders it", () => {
  assert.doesNotMatch(APP_JS, /action === 'creative-model-uninstall'/);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : (p.endsWith('.js') ? [p] : []);
  });
  for (const f of walk(path.join(ROOT, 'renderer'))) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /data-action="creative-model-uninstall"/, f);
  }
});

test('formatFullNumber: absent prints the absent mark, a real zero prints "0"', async () => {
  const { formatFullNumber } = await import('../renderer/social/lib.js');
  for (const absent of [null, undefined, '', '   ', NaN, Infinity, 'abc', true, {}]) {
    assert.equal(formatFullNumber(absent), '—', `absent input ${String(absent)}`);
  }
  assert.equal(formatFullNumber(0), '0');
  assert.equal(formatFullNumber('0'), '0');
  assert.equal(formatFullNumber(12345), '12,345');
  assert.equal(formatFullNumber('1500'), '1,500');
  // 2026-09-25 optimize-16 w0b (u06 fix round): the format kernel prints the U+2212 minus (DESIGN-1.6 §4.2).
  assert.equal(formatFullNumber(-2400), '\u22122,400');
});

test('content: the popover context is cleared at the start of an artist switch', async () => {
  let release;
  const pending = new Promise((r) => { release = r; });
  const prevWindow = globalThis.window;
  globalThis.window = { api: new Proxy({}, { get: () => new Proxy(() => pending, { get: () => () => pending }) }) };
  try {
    const { loadContentChassis } = await import('../renderer/social/screens/content/handlers.js');
    const { setPopoverContext, getPopoverContext } = await import('../renderer/social/components/popover.js');
    const oldVm = { ok: true, accountId: 'artist-a', posts: [] };
    setPopoverContext({ fs: {}, vm: oldVm });
    const state = {
      activeArtistId: 'artist-b',
      contentUniverse: oldVm,
      contentView: 'posts',
      contentLoadLimit: 100,
    };
    const run = loadContentChassis(state);
    // The read for artist-b is still in flight: the previous artist's
    // universe must already be unreachable from the popover.
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(state.contentUniverse, null, 'universe dropped mid-switch');
    const ctx = getPopoverContext();
    assert.ok(ctx, 'context present');
    assert.equal(ctx.vm, null, 'popover context no longer points at the previous artist');
    release(null);
    await run.catch(() => {});
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
});
