'use strict';

// optimize-16 · wave 1d · unit u11-shell — FIX ROUND (2026-09-25).
// Regression pins for the independent verifier's findings:
//   1. the capture-queue read passes `null` (every live artist) as the
//      preload's accountId — `{}` was refused by the handler, so the bell's
//      Needs-you group and the Connections capsule never appeared live;
//   2. readers lose capture / import / create-artist controls in all three
//      layers (render-hide CSS, dispatcher refusal), with one list;
//   3. the bell footer's "too small" count carries a REAL example;
//   4. the Settings swap never fades an ancestor of the liquid indicator;
//   5. boot's wait on the role read is bounded.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, rel), 'utf8');
const { validateAccountId } = require(path.resolve(ROOT, 'electron', 'shared', 'validate.js'));

// A faithful stand-in for the live path: electron/preload.js
// `queue: (accountId, opts) => invoke('collection:queue', accountId ?? null, opts || null)`
// and ipc-handlers.js `_w1AccountOrAll` (null → all; anything else must pass
// validateAccountId) wrapped by `_w1Wrap` (a throw becomes `{ error, code }`).
function liveCollectionStub(readModel, calls) {
  const handler = (accountId, opts) => {
    try {
      if (accountId !== null && accountId !== undefined) validateAccountId(accountId);
      if (opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) throw new Error('Invalid collection:queue options');
      return readModel;
    } catch (err) {
      return { error: err.message, code: 'E_INVALID' };
    }
  };
  return {
    queue: async (accountId, opts) => {
      calls.push([accountId, opts]);
      return handler(accountId ?? null, opts || null);
    },
  };
}

const QUEUE = {
  items: [
    { tier: 'required_missing', service: 'Apple Music', artists: [{ name: 'Elias Thorne', accountId: 'a' }], reason: 'Needed.' },
    { tier: 'overdue', service: 'Pandora', artists: [{ name: 'Elias Thorne', accountId: 'a' }], reason: 'Old.' },
  ],
};

test('queue read: the preload signature is (accountId, opts) and `{}` IS refused by the handler (why the fix exists)', () => {
  assert.match(read('electron/preload.js'), /queue:\s*\(accountId, opts\)\s*=>\s*ipcRenderer\.invoke\(C\.COLLECTION\.QUEUE, accountId \?\? null, opts \|\| null\)/);
  assert.throws(() => validateAccountId({}), /Invalid account ID/);
});

test('queue read: readCaptureQueue asks for EVERY artist with null, and the live-shaped path returns the read model', async () => {
  const { readCaptureQueue, needsYouCount, capturesLeft } = await import(url('layout/bell-model.js'));
  const calls = [];
  const res = await readCaptureQueue({ collection: liveCollectionStub(QUEUE, calls) });
  assert.deepEqual(calls, [[null, undefined]], 'argument 1 is null (all artists); no options object');
  assert.equal(res, QUEUE);
  assert.equal(needsYouCount(res), 2, 'the bell\'s Needs-you count is readable live');
  // 1.9 Task 21: the sidebar row prints capturesLeft (every tier, one per key).
  assert.deepEqual(capturesLeft(res, { artistId: null }), { total: 2, urgent: 2 }, 'the sidebar\'s captures to do are readable live');
  // v2 namespace works the same way.
  const calls2 = [];
  assert.equal(await readCaptureQueue({ v2: { collection: liveCollectionStub(QUEUE, calls2) } }), QUEUE);
});

test('queue read: absent channel, refusal or throw → null (absent ≠ 0), never a zero count', async () => {
  const { readCaptureQueue, needsYouCount } = await import(url('layout/bell-model.js'));
  assert.equal(await readCaptureQueue(null), null);
  assert.equal(await readCaptureQueue({}), null);
  assert.equal(await readCaptureQueue({ collection: { queue: async () => ({ error: 'Invalid account ID', code: 'E_INVALID' }) } }), null);
  assert.equal(await readCaptureQueue({ collection: { queue: async () => { throw new Error('x'); } } }), null);
  assert.equal(await readCaptureQueue({ collection: { queue: async () => ({ data: QUEUE }) } }), QUEUE);
  assert.equal(needsYouCount(null), null);
});

test('queue read: app.js routes through readCaptureQueue and never passes an object as the accountId', () => {
  const app = read('renderer/social/app.js');
  assert.match(app, /return readCaptureQueue\(typeof window !== 'undefined' \? window\.api : null\);/);
  assert.doesNotMatch(app, /\.queue\(\s*\{/, 'no queue({...}) call anywhere in app.js');
  assert.match(read('renderer/social/layout/bell-model.js'), /const res = await c\.queue\(null\);/);
});

// ── Reader gating ─────────────────────────────────────────────────────────────

test('reader gating: WRITER_ONLY_ACTIONS covers capture, import and create-artist controls', async () => {
  const { WRITER_ONLY_ACTIONS } = await import(url('state/collect-role.js'));
  for (const a of ['capture', 'connections-open-capture', 'content-post-refresh', 'open-import',
    'settings-import-workspace', 'open-add-artist', 'open-edit-artist', 'wsadd']) {
    assert.ok(WRITER_ONLY_ACTIONS.includes(a), a + ' is writer-only');
  }
  // Read-only toggles and everyday editorial writes stay for everyone.
  for (const a of ['pitchdesk-capture-toggle', 'journal-new', 'journal-create', 'select-artist', 'route']) {
    assert.ok(!WRITER_ONLY_ACTIONS.includes(a), a + ' stays available to readers');
  }
});


test('reader gating: the CSS layer hides exactly WRITER_ONLY_ACTIONS for readers (one list)', async () => {
  const { WRITER_ONLY_ACTIONS } = await import(url('state/collect-role.js'));
  const css = read('renderer/social/styles/02-shell-topbar.css');
  const hidden = [...css.matchAll(/html\[data-collect-role="reader"\] \[data-action="([a-z0-9-]+)"\]/g)].map((m) => m[1]);
  assert.deepEqual([...hidden].sort(), [...WRITER_ONLY_ACTIONS].sort());
  assert.match(css, /html\[data-collect-role="reader"\] \[data-action="wsadd"\] \{ display: none !important; \}/);
});

test('reader gating: the dispatcher refuses each writer-only action for a reader and runs it for a writer', async () => {
  const { WRITER_ONLY_ACTIONS, isRefusedForReader } = await import(url('state/collect-role.js'));
  const node = (action) => ({ dataset: { action }, closest: () => null });
  for (const a of WRITER_ONLY_ACTIONS) {
    assert.equal(isRefusedForReader('reader', node(a)), true, a + ' refused for a reader');
    assert.equal(isRefusedForReader('writer', node(a)), false, a + ' runs for a writer');
  }
  assert.equal(isRefusedForReader('reader', node('pitchdesk-capture-toggle')), false);
  assert.match(read('renderer/social/app.js'), /if \(isRefusedForReader\(state\.collectRole, target\)\) return Promise\.resolve\(\);/);
});

// ── Bell footer example ───────────────────────────────────────────────────────

test('bell footer: tooSmallExample takes the NEWEST counted row, cut at its measured clause; none → null', async () => {
  const { tooSmallExample } = await import(url('layout/bell-model.js'));
  const rows = [
    { ttl: 'A big rise', date: '2026-09-22', why: null },
    { ttl: '“Pantomime” ran above its usual streams on YouTube Music for 2 weeks: 12 a week against a usual 3, an extra 2% of the artist’s weekly YouTube Music streams', date: '2026-09-21', why: 'under the 10% of weekly streams Today lists' },
    { ttl: 'Older small one', date: '2026-09-07', why: 'too small to matter' },
  ];
  assert.deepEqual(tooSmallExample(rows), {
    text: '“Pantomime” ran above its usual streams on YouTube Music for 2 weeks: 12 a week against a usual 3',
    date: '2026-09-21',
  });
  assert.equal(tooSmallExample([{ ttl: 'x', why: 'older than 30 days of captures' }]), null, 'older rows are not what the count counts');
  assert.equal(tooSmallExample([{ ttl: 'Amber Signal rounding', date: '2026-08-31', why: 'smaller than one rounding step' }]).text, 'Amber Signal rounding');
  assert.equal(tooSmallExample(null), null);
  assert.equal(tooSmallExample([]), null);
});

test('bell footer: the example predicate matches findings-adapter wording for the small + rounding reasons', () => {
  const src = read('renderer/social/adapters/findings-adapter.js');
  assert.match(src, /small: 'too small to matter',/);
  assert.match(src, /rounding: 'smaller than one rounding step',/);
  assert.match(src, /return 'under the ' \+ MATERIAL_FLOOR_TEXT \+ ' of weekly streams Today lists';/);
  assert.match(src, /if \(p\.rounded \|\| p\.reason === 'rounding-step'\) return 'rounding';\s*if \(p\.material === false\) return 'small';/);
  // app.js feeds the example from the same VM it counts from.
  assert.match(read('renderer/social/app.js'), /smallExample: tooSmall > 0 \? tooSmallExample\(onRecordRows\(vm, 'digest'\)\) : null,/);
});

test('bell footer: "{n} too small to alert on · Why?" plus the named, escaped example; no example → count alone', async () => {
  const { buildBellModel } = await import(url('layout/bell-model.js'));
  const { renderShell } = await import(url('layout/shell.js'));
  const MAX = { id: 'm', name: 'Elias Thorne' };
  const KIT = { id: 'k', name: 'Delia <Marsh>' };
  const lanes = {
    m: { rows: [], tooSmall: 4, smallExample: { text: '“Pantomime” ran above its usual streams on YouTube Music for 2 weeks: 12 a week against a usual 3', date: '2026-09-21' } },
    k: { rows: [], tooSmall: 1, smallExample: { text: 'Delia <b>small</b>', date: '2026-09-01' } },
  };
  const m = buildBellModel({ artists: [MAX, KIT], lanes, queue: null, collectRole: 'writer', seen: null });
  assert.equal(m.tooSmall, 5);
  assert.deepEqual(m.tooSmallExample, { text: lanes.m.smallExample.text, date: '2026-09-21', artistName: 'Elias Thorne' }, 'newest across artists, named');
  const html = renderShell({ workspace: { artists: [MAX, KIT] }, route: 'today', bodyHtml: '', themeMode: 'dark', theme: {}, bell: m, notifMenuOpen: true });
  const foot = html.slice(html.indexOf('bell-foot'), html.indexOf('</div></div>', html.indexOf('bell-foot')));
  assert.match(foot, /5 too small to alert on<\/span><span class="bell-foot-sep" aria-hidden="true">·<\/span><button class="linkbtn"[^>]*data-section="alerts">Why\?<\/button>/);
  // 2026-09-27 optimize-16 figure-kit: ONE quiet line; the real example moves
  // into the line's ⓘ (the shared popover), word for word.
  assert.match(foot, /class="fk-tip" data-pop="fk:e\.g\. Elias Thorne: “Pantomime” ran above its usual streams on YouTube Music for 2 weeks: 12 a week against a usual 3"/);

  const m2 = buildBellModel({ artists: [KIT], lanes: { k: lanes.k }, queue: null, collectRole: 'writer', seen: null });
  const html2 = renderShell({ workspace: { artists: [KIT] }, route: 'today', bodyHtml: '', themeMode: 'dark', theme: {}, bell: m2, notifMenuOpen: true });
  assert.match(html2, /e\.g\. Delia &lt;Marsh&gt;: Delia &lt;b&gt;small&lt;\/b&gt;/, 'escaped');
  assert.doesNotMatch(html2, /<b>small<\/b>/);

  const m3 = buildBellModel({ artists: [MAX], lanes: { m: { rows: [], tooSmall: 2, smallExample: null } }, queue: null, collectRole: 'writer', seen: null });
  assert.equal(m3.tooSmallExample, null);
  const html3 = renderShell({ workspace: { artists: [MAX] }, route: 'today', bodyHtml: '', themeMode: 'dark', theme: {}, bell: m3, notifMenuOpen: true });
  assert.match(html3, /2 too small to alert on/);
  assert.doesNotMatch(html3, /fk-tip|e\.g\./, 'never a typed sample');
});

// ── Settings swap: never an ancestor of the liquid indicator ─────────────────

function fakeEl(cls, children = []) {
  const el = {
    cls,
    children,
    classList: { contains: (c) => cls.split(' ').includes(c) },
    querySelector(sel) {
      const want = sel.replace(/^\./, '');
      const stack = [...children];
      while (stack.length) {
        const n = stack.shift();
        if (n.classList.contains(want)) return n;
        stack.push(...n.children);
      }
      return null;
    },
  };
  return el;
}

test('settings swap: sidebarFadeTargets never returns .sb-body or an ancestor of .tab-liquid, nor the indicator', async () => {
  const { sidebarFadeTargets } = await import(url('layout/sidebar-rail.js'));
  const liquid = fakeEl('tab-liquid');
  const tab1 = fakeEl('tab');
  const tab2 = fakeEl('tab');
  const tabs = fakeEl('tabs', [liquid, tab1, tab2]);
  const sw = fakeEl('wsswitch');
  const foot = fakeEl('sb-foot');
  const body = fakeEl('sb-body', [sw, tabs, foot]);
  const out = sidebarFadeTargets(body);
  assert.deepEqual(out.map((e) => e.cls), ['wsswitch', 'tab', 'tab', 'sb-foot']);
  assert.ok(!out.includes(body) && !out.includes(tabs) && !out.includes(liquid));
  // The Settings list has no indicator: its rows fade directly.
  const settingsBody = fakeEl('sb-body', [fakeEl('sn-group'), fakeEl('sn-group')]);
  assert.equal(sidebarFadeTargets(settingsBody).length, 2);
  assert.deepEqual(sidebarFadeTargets(null), []);
});

// ── Boot: the role read is bounded ───────────────────────────────────────────

test('boot: the role is seeded offline and the live read gets at most ROLE_BOOT_BUDGET_MS before first paint', () => {
  const app = read('renderer/social/app.js');
  assert.match(app, /const ROLE_BOOT_BUDGET_MS = 500;/);
  assert.match(app, /seedRoleForBoot\(\);\s*const rolePromise = refreshRole\(\)\.catch\(\(\) => \{\}\);\s*const roleInTime = await settlesWithin\(rolePromise, ROLE_BOOT_BUDGET_MS\);/);
  assert.doesNotMatch(app, /await refreshRole\(\)/, 'first paint never waits on the cloud memberships call unbounded');
  // A late answer that changed the role goes through the router.
  // 2026-09-25 optimize-16 w1d (integration): was a bare render() after
  // setting state.route; now _applyRoleChange() runs navigateTo (reader off
  // Connections) or rerenderWithLoad, and waits for the first paint.
  assert.match(app, /if \(state\.collectRole === seeded\) return;\s*_applyRoleChange\(\);/);
  const apply = app.slice(app.indexOf('async function _applyRoleChange()'), app.indexOf('/** The role from what this Mac already knows'));
  assert.match(apply, /if \(!_booted\) \{ _roleApplyPending = true; return; \}/);
  assert.match(apply, /await navigateTo\(state, 'today', \{ rerenderWithLoad \}\);/);
  assert.match(apply, /await rerenderWithLoad\(\);/);
  assert.doesNotMatch(apply, /(^|[^.\w])render\(\);\s*\}/, 'no bare render() as the role path');
});

test('boot: the offline seed keeps the last confirmed role (decision 4)', async () => {
  const { deriveCollectRole } = await import(url('state/collect-role.js'));
  // seedRoleForBoot's call shape: signedIn true + memberships null + boot.
  assert.equal(deriveCollectRole({ signedIn: true, memberships: null, workspaceRole: 'admin', lastConfirmed: 'reader', boot: true }).role, 'reader');
  assert.equal(deriveCollectRole({ signedIn: true, memberships: null, workspaceRole: 'member', lastConfirmed: 'writer', boot: true }).role, 'writer');
  assert.equal(deriveCollectRole({ signedIn: true, memberships: null, workspaceRole: 'member', lastConfirmed: null, boot: true }).role, 'reader');
  assert.equal(deriveCollectRole({ signedIn: true, memberships: null, workspaceRole: null, lastConfirmed: null, boot: true }).role, 'writer');
  // FU-BOOT rev1 (C3): the same shape outside the boot seed is "signed in,
  // account unknown" and fails safe to a reader.
  assert.deepEqual(deriveCollectRole({ signedIn: true, memberships: null, workspaceRole: null, lastConfirmed: null }), { role: 'reader', source: 'default', confirmed: false });
  const app = read('renderer/social/app.js');
  const seed = app.slice(app.indexOf('function seedRoleForBoot()'), app.indexOf('function seedRoleForBoot()') + 900);
  assert.match(seed, /boot: true,/);
});

test('boot: settlesWithin semantics are implemented with a timer race (no unbounded await)', () => {
  const app = read('renderer/social/app.js');
  const fn = app.slice(app.indexOf('function settlesWithin('), app.indexOf('// ── w1d — THE ONE THEME EVENT'));
  assert.match(fn, /setTimeout\(\(\) => resolve\(false\), ms\)/);
  assert.match(fn, /clearTimeout\(t\); resolve\(true\);/);
});
