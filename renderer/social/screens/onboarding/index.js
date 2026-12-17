// screens/onboarding/index.js — registration for the two dev-switched static
// surfaces: the first-run flow ('onboarding') and the portal sign-in screen
// ('login'). Unit 9, bucket O (UNIT-9-BUILD-BRIEF.md §6; U9-R13/U9-R14).
//
// REACHABILITY (deliberate, and the whole point of the ruling):
//   - NO `NAV_ITEMS` entry (layout/shell.js). Neither surface appears in the
//     topbar, the More menu or the account menu — and therefore neither appears
//     in ⌘K, which indexes NAV_ITEMS only (core/nav-index.js).
//   - NEITHER IS EVER THE BOOT DEFAULT and neither intercepts the launch path.
//     The only way in is the shared dev switch's `devScreen()`
//     (renderer/social/core/dev-switch.js — bucket J's module, brief §3.2),
//     read once by app.js's boot hook. This bucket deliberately does not import
//     it: nothing on these two screens is fixture-backed (see adapter.js's data
//     doctrine note), so the switch is purely a routing concern owned by the
//     shell, and importing it here would add a cross-bucket build dependency
//     for no behavior.
//
// Both registrations are PURE ADDITIONS in the barrel sense — a `registerScreen`
// for a route the shell never links to is inert until something sets
// `state.route` to it.
//
// ctxKeys: [] for both. Every value either screen renders comes from
// GLOBAL_CTX_KEYS (ctx.workspace, ctx.profile, ctx.loading, ctx.routeLoading —
// see ctx/build-ctx.js), so neither declares a screen-specific ctx read and
// neither mutates ctx. The active step is passed to the adapter as an explicit
// argument from `state`, never threaded through ctx, which keeps 'login' — a
// screen with no step at all — free of a key it would never use.
//
// stateInit: the flow's step cursor. Seeded at boot by app.js's
// seedScreenStateInit() (core/screens.js's documented stateInit contract), so
// this bucket needs no edit to state/index.js — which it is forbidden to touch
// (brief §6: "Do not touch app.js/state/index.js").
import { registerActions } from '../../core/events.js';
import { registerScreen } from '../../core/screens.js';
import { buildOnboardingVM, landingRouteFor, ONBOARDING_STEP_COUNT } from './adapter.js';
import { renderOnboarding } from './view.js';
import { renderLogin } from './login.js';
// 1.7 M4: the first-run Welcome is the FIRST FACE of this route. While
// `state.welcomeFlow` is set (app.js sets it at boot on a virgin profile only —
// adapters/welcome-adapter.js) this route renders the Welcome; "Start fresh"
// clears it and the classic three-step flow below takes over.
import { renderWelcome } from '../welcome/view.js';
import { markWelcomeDone } from '../../adapters/welcome-adapter.js';
import '../welcome/index.js';

// ctx === state (the shared app state object app.js's dispatch passes in), the
// same contract every migrated screen's handlers use. Re-render through the
// shared hooks installed on state at boot — never a bespoke render path.
function rerender(ctx) {
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

function rerenderWithLoad(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  return rerender(ctx);
}

function currentStep(ctx) {
  const n = Number(ctx.onboardingStep);
  return Number.isFinite(n) ? Math.min(ONBOARDING_STEP_COUNT, Math.max(1, Math.trunc(n))) : 1;
}

// Leaving the flow (Skip or Finish) goes to the profile mode's own landing
// route — the destination the app already boots to — and resets the cursor so a
// later dev-switched visit starts at step 1 rather than mid-flow. No write, no
// persistence: `onboardingStep` is in-memory only and is never added to the
// `sa_*` localStorage allowlist.
function leaveFlow(ctx) {
  // Reached from the Welcome's "Start fresh": finishing or skipping here is
  // finishing the Welcome, so it never comes back.
  if (ctx.welcomeHandover === true) {
    ctx.welcomeHandover = false;
    markWelcomeDone().catch(() => {});
  }
  ctx.onboardingStep = 1;
  ctx.route = landingRouteFor(ctx.profile);
  return rerenderWithLoad(ctx);
}

export const actions = {
  'onboarding-next': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    ctx.onboardingStep = Math.min(ONBOARDING_STEP_COUNT, currentStep(ctx) + 1);
    return rerender(ctx);
  },
  'onboarding-back': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    ctx.onboardingStep = Math.max(1, currentStep(ctx) - 1);
    return rerender(ctx);
  },
  // Finish and Skip land in the same place; they differ only in what the label
  // promised, and Skip is the one that carries the honest "what will be
  // missing" line beside it (view.js's `.onb-skip-note`).
  'onboarding-finish': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    return leaveFlow(ctx);
  },
  'onboarding-skip': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    return leaveFlow(ctx);
  },
};

registerActions(actions);

// `step` and `booting` are handed to the adapter as explicit arguments read off
// `state`, never threaded onto ctx: it keeps ctxKeys empty for both screens
// (nothing screen-specific is read from ctx at all), and it keeps 'login' — a
// screen with no step — free of a key it would never use. `booting` is
// state.loading, the shell's initial-boot flag, which buildCtx() does not
// currently thread onto ctx (see adapter.js's note).
registerScreen('onboarding', {
  render: (state, ctx) => (state.welcomeFlow
    ? renderWelcome(state.welcomeFlow, ctx && ctx.workspace)
    : renderOnboarding(
      buildOnboardingVM(ctx, { step: state.onboardingStep, booting: state.loading }), ctx,
    )),
  ctxKeys: [],
  stateInit: { onboardingStep: 1, welcomeFlow: null, welcomeHandover: false },
});

registerScreen('login', {
  render: (state, ctx) => renderLogin(buildOnboardingVM(ctx, { booting: state.loading }), ctx),
  ctxKeys: [],
});

export { renderOnboarding, renderLogin, buildOnboardingVM };
