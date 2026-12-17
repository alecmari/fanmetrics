'use strict';

// tests/onboarding-screen.test.js — unit 9, bucket O (onboarding + login).
//
// Covers the contracts UNIT-9-BUILD-BRIEF.md §6 / §7.2 puts on this bucket:
//   - the five states these two static surfaces can genuinely have render
//     (populated · never-configured · initial loading · offline · fatal);
//   - a hostile workspace/user string is escaped everywhere it can reach;
//   - no inline on<word>= handler is ever emitted;
//   - the INERT FORM contract: submit disabled + aria-disabled, no data-action
//     anywhere on the login screen (never a dead live target), no <form>
//     element (so implicit submission cannot navigate the shell), no credential
//     value rendered, read or defaulted;
//   - at most 3 onboarding steps, an honest Skip that names what is missing,
//     and every step action pointing at a REAL existing affordance;
//   - registration: both routes registered, NEITHER in NAV_ITEMS (so neither
//     reaches the topbar, More, the account menu or ⌘K);
//   - exactly ONE Fraunces anchor per rendered screen, and exactly one
//     font-display selector in styles/20-onboarding.css.
//
// House style: node:test + node:assert/strict, CJS, ESM renderer modules
// imported by file:// URL — mirrors tests/roster-screen.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
function rendererUrl(rel) {
  return 'file://' + path.join(ROOT, 'renderer', 'social', rel);
}

let buildOnboardingVM, landingRouteFor, ONBOARDING_STEP_COUNT;
let renderOnboarding, renderLogin, actions, screensReg;

test.before(async () => {
  const adapterMod = await import(rendererUrl('screens/onboarding/adapter.js'));
  buildOnboardingVM = adapterMod.buildOnboardingVM;
  landingRouteFor = adapterMod.landingRouteFor;
  ONBOARDING_STEP_COUNT = adapterMod.ONBOARDING_STEP_COUNT;
  ({ renderOnboarding } = await import(rendererUrl('screens/onboarding/view.js')));
  ({ renderLogin } = await import(rendererUrl('screens/onboarding/login.js')));
  const indexMod = await import(rendererUrl('screens/onboarding/index.js')); // registers both screens + actions
  actions = indexMod.actions;
  screensReg = await import(rendererUrl('core/screens.js'));
  // layout/shell.js is deliberately NOT imported here. It belongs to another
  // bucket, and pulling it into this file's before-hook would let an unrelated
  // in-flight edit there take out all 30-odd assertions below instead of the
  // one that actually depends on it. The single NAV_ITEMS test imports it
  // itself.
});

// A workspace VM shaped exactly like adapters/workspace-adapter.js's output.
function ws(overrides = {}) {
  return {
    artists: [],
    activeArtistId: null,
    user: { name: 'Alec', role: 'Admin' },
    orgMode: false,
    name: 'Northside',
    timezone: null,
    role: 'admin',
    ...overrides,
  };
}

function artist(over = {}) {
  return {
    id: 'a1', name: 'Elias Thorne III', enabledPlatforms: ['instagram', 'tiktok'],
    totalReach: 1000, lastScrapedAt: null, status: 'stale', ...over,
  };
}

function ctxOf(workspace, extra = {}) {
  return { workspace, profile: null, loading: false, routeLoading: false, ...extra };
}

const INLINE_HANDLER_RE = /\son[a-zA-Z]+\s*=\s*["']/;

// ── adapter: state machine ────────────────────────────────────────────────────

test('buildOnboardingVM: absent ctx never throws and reports the honest fatal state', () => {
  const vm = buildOnboardingVM();
  assert.strictEqual(vm.state, 'fatal', 'no workspace and not loading is a real read-model failure');
  assert.strictEqual(vm.provenance, 'read-model', 'nothing on this surface is fabricated, so nothing is labelled fixture');
  assert.strictEqual(vm.steps.length, ONBOARDING_STEP_COUNT);
});

test('buildOnboardingVM: loading wins over every other state (initial-loading rung)', () => {
  // `booting` is the real signal (state.loading, handed in by the render
  // lambda); ctx.loading/ctx.routeLoading are honoured too so this keeps
  // working if buildCtx ever threads them.
  assert.strictEqual(buildOnboardingVM(ctxOf(null), { booting: true }).state, 'loading');
  assert.strictEqual(buildOnboardingVM(ctxOf(null, { loading: true })).state, 'loading');
  assert.strictEqual(buildOnboardingVM(ctxOf(ws(), { routeLoading: true })).state, 'loading');
});

test('buildOnboardingVM: a still-booting shell never shows the fatal rung', () => {
  // The false-alarm guard: an unresolved workspace during boot is "not yet",
  // not "failed". Fatal is only reachable once boot has finished.
  assert.strictEqual(buildOnboardingVM(ctxOf(null), { booting: true }).state, 'loading');
  assert.strictEqual(buildOnboardingVM(ctxOf(null), { booting: false }).state, 'fatal');
});

test('buildOnboardingVM: a real workspace is ready, and never more than 3 steps (U9-R14)', () => {
  const vm = buildOnboardingVM(ctxOf(ws()));
  assert.strictEqual(vm.state, 'ready');
  assert.ok(vm.steps.length <= 3, 'the flow is capped at three steps');
  assert.strictEqual(vm.stepCount, vm.steps.length);
});

test('buildOnboardingVM: step index is clamped to the flow, never out of range', () => {
  assert.strictEqual(buildOnboardingVM(ctxOf(ws()), { step: 0 }).stepIndex, 1);
  assert.strictEqual(buildOnboardingVM(ctxOf(ws()), { step: 99 }).stepIndex, ONBOARDING_STEP_COUNT);
  assert.strictEqual(buildOnboardingVM(ctxOf(ws()), { step: 'x' }).stepIndex, 1);
  assert.strictEqual(buildOnboardingVM(ctxOf(ws())).stepIndex, 1);
});

// ── adapter: the never-configured branches teach their own setup (Q24) ────────

test('step 2 branches on the REAL missing piece, and every action is an existing affordance', () => {
  const empty = buildOnboardingVM(ctxOf(ws()), { step: 2 }).step;
  assert.strictEqual(empty.action.kind, 'guided', 'zero artists is the true never-configured condition');
  assert.strictEqual(empty.action.action, 'open-add-artist', 'links to the app\'s real add-artist drawer');

  const noAccounts = buildOnboardingVM(
    ctxOf(ws({ artists: [artist({ enabledPlatforms: [] })] })), { step: 2 },
  ).step;
  assert.strictEqual(noAccounts.action.action, 'route');
  // W3 LIVE-QA (finding 7): Connections is its OWN route now. It was a Settings
  // section when this step was written, and the stale `{ route: 'settings',
  // section: 'connections' }` pair no longer resolves — isSettingsSection()
  // rejects the id, so the deep link landed on Settings' default section.
  assert.strictEqual(noAccounts.action.route, 'connections', 'deep-links the real Connections ROUTE');
  assert.strictEqual(noAccounts.action.section, undefined, 'no section id — Connections is not a Settings section any more');
  assert.strictEqual(noAccounts.action.kind, 'primary');

  const done = buildOnboardingVM(ctxOf(ws({ artists: [artist()] })), { step: 2 }).step;
  assert.strictEqual(done.action.kind, 'quiet', 'a complete workspace does not need an accent action');
});

test('exactly one accent control per step — a step that spends it hands Next a neutral button', () => {
  for (const step of buildOnboardingVM(ctxOf(ws())).steps) {
    const spends = step.action && (step.action.kind === 'primary' || step.action.kind === 'guided');
    assert.strictEqual(step.nextIsPrimary, !spends, `step ${step.index} accent budget`);
  }
});

test('facts come from the workspace read model, never invented', () => {
  const vm = buildOnboardingVM(ctxOf(ws({
    artists: [artist(), artist({ id: 'a2', enabledPlatforms: ['spotify'], lastScrapedAt: '2026-07-20T00:00:00.000Z' })],
  })));
  assert.strictEqual(vm.facts.artistCount, 2);
  assert.strictEqual(vm.facts.accountCount, 3, 'summed from enabledPlatforms, not guessed');
  assert.strictEqual(vm.facts.lastCaptureAt, '2026-07-20T00:00:00.000Z', 'newest capture across the roster');
  assert.strictEqual(vm.facts.workspaceName, 'Northside');
});

test('no capture yet is a fact, not a fabricated timestamp', () => {
  const vm = buildOnboardingVM(ctxOf(ws({ artists: [artist()] })));
  assert.strictEqual(vm.facts.lastCaptureAt, null);
  assert.strictEqual(vm.facts.lastCaptureLabel, null);
  const html = renderOnboarding(buildOnboardingVM(ctxOf(ws({ artists: [artist()] })), { step: 3 }));
  assert.ok(html.includes('No capture yet'), 'step 3 states the absence plainly');
});

test('the Skip note names exactly what will be missing for the CURRENT state', () => {
  const noArtist = buildOnboardingVM(ctxOf(ws())).skipNote;
  assert.match(noArtist, /Today, Explore, Music and Content/, 'names the surfaces that stay empty');
  assert.doesNotMatch(noArtist, /Timeline/, 'never names a deleted surface (RUL-07)');

  const noAccounts = buildOnboardingVM(ctxOf(ws({ artists: [artist({ enabledPlatforms: [] })] }))).skipNote;
  assert.match(noAccounts, /no metric is\s+captured|no metric is captured/);

  const done = buildOnboardingVM(ctxOf(ws({ artists: [artist({ lastScrapedAt: '2026-07-20T00:00:00.000Z' })] }))).skipNote;
  assert.match(done, /setup is complete/, 'never invents a missing piece when nothing is missing');
});

test('landingRouteFor resolves the profile mode\'s own landing route, defaulting honestly', () => {
  assert.strictEqual(landingRouteFor(null), 'today');
  assert.strictEqual(landingRouteFor({ modeId: 'manager' }), 'roster');
  assert.strictEqual(landingRouteFor({ modeId: 'nonsense' }), 'today');
});

// ── view: the five states ─────────────────────────────────────────────────────

test('onboarding renders the loading rung as static geometry (no shimmer class)', () => {
  const html = renderOnboarding(buildOnboardingVM(ctxOf(null), { booting: true }));
  assert.ok(html.includes('data-onb="flow"'), 'the design marker is always present');
  assert.ok(html.includes('sg-sk-rows'), 'uses the shared static skeleton');
  assert.ok(!/shimmer|pulse/i.test(html), 'no shimmer/pulse anywhere in the loading state');
});

test('onboarding renders the fatal rung when the workspace read model resolved to nothing', () => {
  const html = renderOnboarding(buildOnboardingVM(ctxOf(null)));
  assert.ok(html.includes('sg-fatal'), 'uses the shared fatal panel, not a bespoke one');
  assert.ok(html.includes('Workspace unavailable'));
});

test('onboarding renders the never-configured step through the ratified guided grammar', () => {
  const html = renderOnboarding(buildOnboardingVM(ctxOf(ws()), { step: 2 }));
  assert.ok(html.includes('sg-guided'), 'never-configured uses section-grammar, not a bespoke empty block');
  assert.ok(html.includes('data-action="open-add-artist"'));
  assert.ok(!html.includes('onb-facts'), 'the guided block already states the condition — no restated counts');
});

test('onboarding renders the populated flow: position, anchor, facts, footer, skip note', () => {
  const html = renderOnboarding(buildOnboardingVM(ctxOf(ws({ artists: [artist()] })), { step: 1 }));
  assert.ok(html.includes('data-onb="flow"'));
  assert.ok(html.includes('data-onb-step="1"'));
  assert.ok(html.includes('Step 1 of 3'), 'step position is visible');
  assert.ok(html.includes('onb-anchor'));
  assert.ok(html.includes('onb-facts'), 'real workspace facts render');
  assert.ok(html.includes('Northside'), 'the real workspace name, not a placeholder');
  assert.ok(html.includes('data-action="onboarding-next"'));
  assert.ok(html.includes('data-action="onboarding-skip"'));
  assert.ok(html.includes('onb-skip-note'));
  assert.ok(!html.includes('data-action="onboarding-back"'), 'step 1 renders no Back control at all');
});

test('onboarding renders Back from step 2 and Finish on the last step', () => {
  const mid = renderOnboarding(buildOnboardingVM(ctxOf(ws({ artists: [artist()] })), { step: 2 }));
  assert.ok(mid.includes('data-action="onboarding-back"'));
  const last = renderOnboarding(buildOnboardingVM(ctxOf(ws({ artists: [artist()] })), { step: 3 }));
  assert.ok(last.includes('data-action="onboarding-finish"'));
  assert.ok(!last.includes('data-action="onboarding-next"'), 'the last step offers Finish, not Next');
});

test('onboarding renders the offline rung when the adapter reports it', () => {
  const vm = { ...buildOnboardingVM(ctxOf(ws({ artists: [artist()] }))), offline: true };
  const html = renderOnboarding(vm);
  assert.ok(html.includes('sg-offline'), 'uses the shared offline ribbon');
});

test('renderOnboarding tolerates a missing VM instead of throwing', () => {
  assert.strictEqual(renderOnboarding(null), '');
  assert.strictEqual(renderLogin(null), '');
});

// ── login: the inert contract (U9-R13) ───────────────────────────────────────

test('login renders labelled fields with honest autocomplete and no value', () => {
  const html = renderLogin(buildOnboardingVM(ctxOf(ws())));
  assert.ok(html.includes('data-onb="login"'), 'the design marker is always present');
  assert.ok(html.includes('<label class="onb-label" for="onb-login-email"'));
  assert.ok(html.includes('id="onb-login-email"'));
  assert.ok(html.includes('autocomplete="username"'));
  assert.ok(html.includes('type="password"'));
  assert.ok(html.includes('autocomplete="current-password"'));
  assert.ok(!/<input[^>]*\svalue=/.test(html), 'no credential value is ever rendered or defaulted');
});

test('login submit is disabled, aria-disabled, and registers NO action (never a dead live target)', () => {
  const html = renderLogin(buildOnboardingVM(ctxOf(ws())));
  assert.match(html, /class="btn primary onb-submit" disabled aria-disabled="true"/);
  assert.ok(!html.includes('data-action='), 'the whole login screen registers no delegated action at all');
});

test('login renders no <form> element — implicit submission cannot navigate the shell', () => {
  const html = renderLogin(buildOnboardingVM(ctxOf(ws())));
  assert.ok(!/<form[\s>]/i.test(html));
});

test('login states the portal doctrine as fact, dry-plain, under the product brand', () => {
  const html = renderLogin(buildOnboardingVM(ctxOf(ws())));
  assert.ok(html.includes('Fanmetrics'), 'product brand');
  assert.ok(!html.includes('Green Door'), 'org identity never appears as product chrome');
  assert.ok(html.includes('Sign-in is managed on the web portal. Not connected yet.'));
  assert.match(html, /org admin creates accounts in the web portal/);
  assert.ok(!html.includes('!'), 'no exclamation points anywhere in the copy');
});

test('login renders the loading and offline rungs it can genuinely have', () => {
  const loading = renderLogin(buildOnboardingVM(ctxOf(null), { booting: true }));
  assert.ok(loading.includes('sg-sk-rows'));
  assert.ok(loading.includes('data-onb="login"'));
  // Login reads no data, so a missing workspace is not an error for it — the
  // form still renders rather than a fatal panel.
  const noWorkspace = renderLogin(buildOnboardingVM(ctxOf(null)));
  assert.ok(noWorkspace.includes('onb-form'));
  assert.ok(!noWorkspace.includes('sg-fatal'));
  const vm = { ...buildOnboardingVM(ctxOf(ws())), offline: true };
  vm.login = { ...vm.login, offlineNote: 'No network, so the portal could not be reached even once sign-in is wired.' };
  assert.ok(renderLogin(vm).includes('sg-offline'));
});

// ── escaping + no inline handlers ────────────────────────────────────────────

const HOSTILE = '<img src=x onerror="alert(1)"><script>bad()</script>';

test('a hostile workspace/user string is escaped everywhere it can reach', () => {
  const ctx = ctxOf(ws({ name: HOSTILE, user: { name: HOSTILE, role: HOSTILE } }));
  for (const step of [1, 2, 3]) {
    const html = renderOnboarding(buildOnboardingVM(ctx, { step }));
    assert.ok(!html.includes('<img src=x'), `step ${step}: raw tag must not survive`);
    assert.ok(!html.includes('<script>'), `step ${step}: raw script tag must not survive`);
  }
  const step1 = renderOnboarding(buildOnboardingVM(ctx, { step: 1 }));
  assert.ok(step1.includes('&lt;img src=x'), 'the hostile string renders escaped, not dropped');
});

test('no inline on<word>= event-handler attribute is emitted by either surface', () => {
  const ctx = ctxOf(ws({ name: HOSTILE, artists: [artist({ name: HOSTILE })] }));
  const htmls = [
    renderOnboarding(buildOnboardingVM(ctx, { step: 1 })),
    renderOnboarding(buildOnboardingVM(ctx, { step: 2 })),
    renderOnboarding(buildOnboardingVM(ctx, { step: 3 })),
    renderOnboarding(buildOnboardingVM(ctxOf(null), { booting: true })),
    renderOnboarding(buildOnboardingVM(ctxOf(null))),
    renderLogin(buildOnboardingVM(ctx)),
  ];
  for (const html of htmls) {
    assert.ok(!INLINE_HANDLER_RE.test(html), 'delegated data-action only — never an inline handler');
  }
});

// ── handlers ─────────────────────────────────────────────────────────────────

function fakeState(over = {}) {
  let rendered = 0;
  let reloaded = 0;
  const st = {
    route: 'onboarding',
    onboardingStep: 1,
    profile: null,
    _render: () => { rendered += 1; },
    _rerenderWithLoad: () => { reloaded += 1; },
    counts: () => ({ rendered, reloaded }),
    ...over,
  };
  return st;
}

test('onboarding-next / onboarding-back move the cursor and clamp at both ends', () => {
  const st = fakeState();
  actions['onboarding-next'](null, st, 'click');
  assert.strictEqual(st.onboardingStep, 2);
  actions['onboarding-next'](null, st, 'click');
  actions['onboarding-next'](null, st, 'click');
  assert.strictEqual(st.onboardingStep, ONBOARDING_STEP_COUNT, 'never past the last step');
  actions['onboarding-back'](null, st, 'click');
  actions['onboarding-back'](null, st, 'click');
  actions['onboarding-back'](null, st, 'click');
  assert.strictEqual(st.onboardingStep, 1, 'never before the first step');
  assert.ok(st.counts().rendered > 0, 're-renders through the shared hook');
});

test('handlers ignore non-click event types', () => {
  const st = fakeState();
  actions['onboarding-next'](null, st, 'input');
  assert.strictEqual(st.onboardingStep, 1);
});

test('Skip and Finish both leave for the profile mode\'s landing route and reset the cursor', () => {
  for (const name of ['onboarding-skip', 'onboarding-finish']) {
    const st = fakeState({ onboardingStep: 3 });
    actions[name](null, st, 'click');
    assert.strictEqual(st.route, 'today', `${name} lands on the artist-mode landing route`);
    assert.strictEqual(st.onboardingStep, 1, `${name} resets the cursor`);
    assert.strictEqual(st.counts().reloaded, 1, `${name} reloads route data for the destination`);
  }
  const mgr = fakeState({ profile: { modeId: 'manager' } });
  actions['onboarding-skip'](null, mgr, 'click');
  assert.strictEqual(mgr.route, 'roster', 'manager mode lands on its own landing route');
});

test('the flow writes nothing but its in-memory cursor (no persistence, no credential)', () => {
  const st = fakeState();
  const before = Object.keys(st).sort();
  actions['onboarding-next'](null, st, 'click');
  assert.deepEqual(Object.keys(st).sort(), before, 'no new state key is created by the flow');
});

// ── registration + reachability ──────────────────────────────────────────────

test('both routes are registered screens with a render fn and no route loader', () => {
  for (const route of ['onboarding', 'login']) {
    const screen = screensReg.getScreen(route);
    assert.ok(screen, `'${route}' must be registered`);
    assert.strictEqual(typeof screen.render, 'function');
    assert.strictEqual(screen.load, undefined, `'${route}' fetches nothing, so it declares no loader`);
  }
});

test('neither surface declares a screen-specific ctx key (both read GLOBAL keys only)', () => {
  assert.deepEqual(screensReg.getScreenMeta('onboarding').ctxKeys, []);
  assert.deepEqual(screensReg.getScreenMeta('login').ctxKeys, []);
  // 1.7 M4: the Welcome's in-memory flow rides the same route.
  assert.deepEqual(screensReg.getScreenMeta('onboarding').stateInit, { onboardingStep: 1, welcomeFlow: null, welcomeHandover: false });
});

test('NEITHER route appears in NAV_ITEMS — so neither reaches the topbar, More, the account menu or ⌘K', async () => {
  const { NAV_ITEMS } = await import(rendererUrl('layout/shell.js'));
  const routes = NAV_ITEMS.map((n) => n.route || n.id);
  assert.ok(!routes.includes('onboarding'), 'onboarding is dev-switched only');
  assert.ok(!routes.includes('login'), 'login is dev-switched only');
});

// ── the one Fraunces anchor ──────────────────────────────────────────────────

test('exactly one Fraunces anchor element renders per screen', () => {
  const count = (html) => (html.match(/class="onb-anchor"/g) || []).length;
  assert.strictEqual(count(renderOnboarding(buildOnboardingVM(ctxOf(ws({ artists: [artist()] }))))), 1);
  assert.strictEqual(count(renderLogin(buildOnboardingVM(ctxOf(ws())))), 1);
});

test('styles/20-onboarding.css declares no font-display selector and no raw hex', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '20-onboarding.css'), 'utf8');
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const anchors = stripped.match(/font-family\s*:\s*var\(\s*--font-display\s*\)/g) || [];
  // 2026-09-24 optimize-16 (item 71): the anchor moved to the 1.5 display style
  // (Hanken Grotesk), so the partial now sets Fraunces nowhere.
  assert.strictEqual(anchors.length, 0, 'no Fraunces in the onboarding partial');
  assert.deepEqual(stripped.match(/#[0-9a-fA-F]{3,8}\b/g) || [], [], 'tokens only — no raw hex');
  assert.ok(!/transition\s*:\s*all\b/i.test(stripped));
  assert.ok(!/@keyframes/i.test(stripped), 'no animation of any kind on these surfaces');
});
