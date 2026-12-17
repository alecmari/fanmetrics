'use strict';

// tests/r19-liveliness-handler.test.js — the one `set-liveliness` handler
// (1.9 Plan B, Task 9, rulings R36 and R53; screens/settings/liveliness.js)
// and the in-memory profile staying in step with the stored one
// (state/profile-sync.js).
//
// THE BUG. The old Motion control (`ap-motion-profile`) saved the stored
// profile without touching `state.profile`, so the next sidebar toggle
// (app.js, `sidebar-toggle`) re-applied the stale in-memory profile and put
// Motion back to Standard. The Density and Chart colours controls had the
// same omission. The sidebar toggle's code below is the real code, read out of
// app.js and run, so a change there is tested too.
//
// DRAGGING. While the thumb moves (`input`) the setting applies in place:
// html[data-motion], aria-valuetext, the fill and the readout change, nothing
// is saved and nothing is rebuilt. When the drag ends (`change`) it is saved
// once, the in-memory profile is updated with it, and the screen repaints.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const href = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

function installEnv() {
  const mem = {};
  const vars = {};
  const root = {
    dataset: { mode: 'light' },
    style: { setProperty(k, v) { vars[k] = v; }, removeProperty(k) { delete vars[k]; }, getPropertyValue(k) { return vars[k] || ''; } },
    getAttribute: () => null, setAttribute() {}, removeAttribute() {},
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
  };
  const prev = {};
  const set = (k, v) => { prev[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
  set('localStorage', { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } });
  const doc = { documentElement: root, activeElement: null, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, body: null, getElementById: () => null };
  set('document', doc);
  set('innerWidth', 1440);
  set('innerHeight', 900);
  set('window', { addEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }) });
  return {
    mem, root, doc,
    stored: () => JSON.parse(mem.sa_profile || '{}'),
    restore() { for (const [k, d] of Object.entries(prev)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } },
  };
}

// A rendered kit slider, faked just enough for the in-place paint.
function fakeSlider(value, labels) {
  const props = {};
  const out = { textContent: labels[value] };
  const ticks = labels.map((t, i) => {
    const cls = new Set(i === value ? ['is-at'] : []);
    return { textContent: t, classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: (c) => cls.has(c) } };
  });
  const wrap = {
    style: { setProperty(k, v) { props[k] = v; } },
    querySelector: (sel) => (sel === '.kit-slider__out' ? out : null),
    querySelectorAll: (sel) => (sel === '.kit-slider__tick' ? ticks : []),
  };
  const attrs = { 'aria-valuetext': labels[value], min: '0', max: String(labels.length - 1) };
  const input = {
    id: 'apset-liveliness',
    value: String(value),
    dataset: { action: 'set-liveliness' },
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    setAttribute: (n, v) => { attrs[n] = String(v); },
    closest: (sel) => (sel === '.kit-slider' ? wrap : null),
  };
  return { input, wrap, out, ticks, props, attrs };
}

// The sidebar toggle's own code, read out of app.js and run.
function sidebarToggle() {
  const src = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  const m = src.match(/if \(action === 'sidebar-toggle'\) \{([\s\S]*?)\n {4}return;\n {2}\}/);
  assert.ok(m, 'found the sidebar-toggle branch in app.js');
  // eslint-disable-next-line no-new-func
  return new Function('state', 'applyProfile', 'toggleSidebarRail', 'render', m[1]);
}

let H;
let live;
test.before(async () => {
  live = await import(href('components', 'kit', 'liveliness.js'));
});

test('set-liveliness: dragging applies in place and saves nothing; the drag end saves once and updates state.profile', async () => {
  const env = installEnv();
  try {
    H = await import(href('screens', 'settings', 'liveliness.js'));
    const { loadProfile } = await import(href('profile.js'));
    const handler = H.livelinessActions['set-liveliness'];
    const labels = live.LIVELINESS_STOPS.map((s) => s.label);
    const ctx = { profile: loadProfile(), renders: 0, _render() { this.renders += 1; } };
    const s = fakeSlider(3, labels);

    s.input.value = '2';
    await handler(s.input, ctx, 'input');
    assert.equal(env.root.dataset.motion, 'calm', 'html[data-motion] follows the thumb');
    assert.equal(s.attrs['aria-valuetext'], 'Calm');
    assert.equal(s.props['--val'], '0.5');
    assert.equal(s.out.textContent, 'Calm');
    assert.ok(s.ticks[2].classList.contains('is-at') && !s.ticks[3].classList.contains('is-at'));
    assert.equal(env.mem.sa_profile, undefined, 'nothing saved mid-drag');
    assert.equal(ctx.renders, 0, 'nothing rebuilt mid-drag');

    s.input.value = '0';
    await handler(s.input, ctx, 'input');
    assert.equal(env.root.dataset.motion, 'instant');
    await handler(s.input, ctx, 'click');
    assert.equal(env.mem.sa_profile, undefined, 'a click is not a commit');

    await handler(s.input, ctx, 'change');
    assert.equal(env.stored().motionId, 'instant', 'saved when the drag ends');
    assert.equal(ctx.profile.motionId, 'instant', 'and the in-memory profile with it');
    assert.equal(ctx.renders, 1, 'one repaint at the end');
  } finally { env.restore(); }
});

test('set-liveliness, then the sidebar toggle: Motion stays what was chosen (the reset bug)', async () => {
  const env = installEnv();
  try {
    H = await import(href('screens', 'settings', 'liveliness.js'));
    const { loadProfile, applyProfile } = await import(href('profile.js'));
    const state = { profile: loadProfile(), _render() {} };
    const s = fakeSlider(3, live.LIVELINESS_STOPS.map((x) => x.label));
    s.input.value = '4';
    await H.livelinessActions['set-liveliness'](s.input, state, 'input');
    await H.livelinessActions['set-liveliness'](s.input, state, 'change');
    sidebarToggle()(state, applyProfile, (fn) => fn(), () => {});
    assert.equal(state.profile.ui.navCollapsed, true, 'the toggle ran');
    assert.equal(env.stored().motionId, 'flowing', 'stored Motion survives the toggle');
    assert.equal(env.root.dataset.motion, 'flowing');
  } finally { env.restore(); }
});

test('set-liveliness marks an open Customizer as changed, so Revert is offered', async () => {
  const env = installEnv();
  try {
    H = await import(href('screens', 'settings', 'liveliness.js'));
    const { loadProfile } = await import(href('profile.js'));
    const ctx = { profile: loadProfile(), customizer: { dirty: false }, _render() {} };
    const s = fakeSlider(3, live.LIVELINESS_STOPS.map((x) => x.label));
    s.input.value = '1';
    await H.livelinessActions['set-liveliness'](s.input, ctx, 'change');
    assert.equal(ctx.customizer.dirty, true);
    assert.equal(env.stored().motionId, 'reduced');
  } finally { env.restore(); }
});

test('set-liveliness is registered once, in the global map Settings registers on every route', () => {
  const handlers = fs.readFileSync(path.join(SOCIAL, 'screens', 'settings', 'handlers.js'), 'utf8');
  assert.match(handlers, /import \{ livelinessActions \} from '\.\/liveliness\.js';/);
  assert.match(handlers, /export const actions = \{[\s\S]*?\.\.\.livelinessActions,[\s\S]*?\};/);
  const index = fs.readFileSync(path.join(SOCIAL, 'screens', 'settings', 'index.js'), 'utf8');
  assert.match(index, /registerActions\(actions\);/, 'the merged map is registered globally');
  let count = 0;
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith('.js')) count += (fs.readFileSync(p, 'utf8').match(/'set-liveliness'\s*:/g) || []).length;
    }
  };
  walk(SOCIAL);
  assert.equal(count, 1, 'one handler in the renderer');
});

// ── Density and Chart colours: the same omission, fixed by the profile sync ─
for (const [action, v, field] of [['ap-density', 'compact', 'density'], ['ap-palette', 'colorblind', 'chartPalette']]) {
  test(`${action}: the in-memory profile follows the stored one, and the sidebar toggle keeps it`, async () => {
    const env = installEnv();
    try {
      const ap = await import(href('components', 'appearance-panel.js'));
      const { loadProfile, applyProfile } = await import(href('profile.js'));
      const { installProfileSync } = await import(href('state', 'profile-sync.js'));
      const state = { profile: loadProfile() };
      const off = installProfileSync(state, ap.onAppearanceChange);
      try {
        assert.equal(ap.handleAppearanceAction({ dataset: { action, v } }, 'click'), true);
        assert.equal(state.profile[field], v, 'state.profile updated with the store');
        sidebarToggle()(state, applyProfile, (fn) => fn(), () => {});
        assert.equal(env.stored()[field], v, `stored ${field} survives the toggle`);
      } finally { off(); }
    } finally { env.restore(); }
  });
}

test('the profile sync copies only the appearance fields; a campaign mode in memory stays in memory', async () => {
  const { syncAppearanceFields, APPEARANCE_PROFILE_FIELDS } = await import(href('state', 'profile-sync.js'));
  assert.deepEqual([...APPEARANCE_PROFILE_FIELDS], ['motionId', 'density', 'chartPalette']);
  const state = { profile: { modeId: 'campaign', motionId: 'standard', density: 'comfortable', ui: { navCollapsed: true } } };
  syncAppearanceFields(state, { modeId: 'artist', motionId: 'calm', density: 'compact', chartPalette: 'vivid', ui: { navCollapsed: false } });
  assert.deepEqual(state.profile, { modeId: 'campaign', motionId: 'calm', density: 'compact', chartPalette: 'vivid', ui: { navCollapsed: true } });
});

test('app.js installs the profile sync once at boot', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.equal((src.match(/installProfileSync\(state, onAppearanceChange\)/g) || []).length, 1);
});

// B2 (fix round 1): one committed change is one render. Settings' appearance
// listener (sections/appearance.js) re-renders on every committed write once
// Settings has rendered; the handler commits inside
// commitWithoutSurfaceRender() and renders once itself, so it is one render
// whether Settings has been drawn (the listener is live) or not.
test('set-liveliness: one change is exactly one render, with or without Settings drawn first', async () => {
  const env = installEnv();
  try {
    H = await import(href('screens', 'settings', 'liveliness.js'));
    const st = await import(href('screens', 'settings', 'sections', 'appearance.js'));
    const { loadProfile } = await import(href('profile.js'));
    const handler = H.livelinessActions['set-liveliness'];
    const labels = live.LIVELINESS_STOPS.map((s) => s.label);

    // Settings drawn: the section remembers this ctx and its listener is live.
    const ctx = { profile: loadProfile(), renders: 0, _render() { this.renders += 1; } };
    st.renderAppearanceSection(null, ctx);
    const s = fakeSlider(3, labels);
    s.input.value = '2';
    await handler(s.input, ctx, 'change');
    assert.equal(env.stored().motionId, 'calm');
    assert.equal(ctx.renders, 1, 'one render with the Settings listener live');

    // A commit from elsewhere still repaints Settings (the listener works).
    const P = await import(href('components', 'appearance-panel.js'));
    P.setMotion('flowing');
    assert.equal(ctx.renders, 2, 'another writer still repaints Settings once');

    // The Customizer or the panel over another screen: a different ctx.
    const other = { profile: loadProfile(), customizer: { dirty: false }, renders: 0, _render() { this.renders += 1; } };
    s.input.value = '1';
    await handler(s.input, other, 'change');
    assert.equal(other.renders, 1, 'one render on the other route');
    assert.equal(ctx.renders, 2, 'and none through the remembered Settings ctx');
    assert.equal(other.customizer.dirty, true);
  } finally { env.restore(); }
});
