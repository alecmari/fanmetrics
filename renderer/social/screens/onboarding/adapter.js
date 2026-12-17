// screens/onboarding/adapter.js — VM shaping for the first-run flow AND the
// static portal-login screen (unit 9, bucket O; UNIT-9-BUILD-BRIEF.md §6 "O —
// onboarding + login", rulings U9-R13 / U9-R14).
//
// ONE adapter, two surfaces. buildOnboardingVM(ctx, opts) returns a VM whose
// `flow` half backs screens/onboarding/view.js (renderOnboarding) and whose
// `login` half backs screens/onboarding/login.js (renderLogin) — the frozen
// module map (brief §3.1) names exactly one adapter export for both, so the
// shell fields (state/offline/workspace facts) are derived once and shared
// rather than duplicated in two builders that could drift.
//
// ── Data doctrine (KICKOFF §3) ─────────────────────────────────────────────
// KICKOFF §3 splits the doctrine by whether a read model exists:
//   "Where a read model exists … the screen's adapter calls it for real."
//   "Where none exists … build a typed adapter stub … plus a ?fixtures=1-style
//    dev switch … Fixture data … never rendered as real by default."
// Onboarding falls on the FIRST side, so this adapter carries NO fixture
// branch and NO dev switch of its own:
//   - every fact it renders (workspace name, local user + role, artist count,
//     enabled platform-account count, last capture) comes from the ALREADY-
//     LOADED workspace read model (ctx.workspace ← adapters/workspace-adapter.js
//     ← window.api.v2.workspace.load()). Zero new IPC, zero new query.
//   - the honest never-configured state (no artists / no accounts / no capture)
//     is therefore the REAL state of a real empty install, not a simulated one
//     — which is strictly better evidence for the pixel gate than a fixture,
//     because the smoke harness photographs it from a genuinely empty profile
//     and photographs the populated variant from the populated clone.
// Consequence for provenance labelling: every derived fact is stamped
// `provenance: 'read-model'`. Nothing in this file is ever labelled 'fixture',
// because nothing in this file is fabricated. The shared ambient dev switch
// (core/dev-switch.js's devFlag/devScreen, brief §3.2) is bucket J's module and
// is NOT imported here — this bucket needs no fixture leg, and `devScreen()` is
// consumed by the boot hook in app.js (also J's file), never by the screen.
//
// TODO(read-model): org IDENTITY (display name + avatar for the org-identity
// slot) has no read model yet — `state.org` does not exist (the same gap
// screens/roster/index.js records). Step 1 therefore shows the WORKSPACE name
// (real, editable in Settings ▸ Workspace) and omits org branding entirely,
// rather than inventing an org label. Requested contract addition, identical to
// Roster's: an `org:identity:get` read model returning { name, avatarUrl }.
//
// TODO(portal-auth): the login half has no backend of any kind this run — no
// auth IPC channel, no credential store, no session. The VM therefore carries
// only labels + the inert-form contract; it never carries, reads or returns a
// credential value. See login.js for the rendered seam.
import { formatScrapeAge } from '../../lib.js';
import { MODE_CONFIGS, t } from '../../profile.js';

export const ONBOARDING_STEP_COUNT = 3;

// The landing route this profile mode boots to — reused by both "Skip setup"
// and "Finish" so neither invents a destination. Falls back to 'today' exactly
// the way profile.js's own t() falls back to the artist-mode entry.
export function landingRouteFor(profile) {
  const modeId = (profile && profile.modeId) || 'artist';
  const cfg = MODE_CONFIGS[modeId] || MODE_CONFIGS.artist;
  return cfg.landingRoute || 'today';
}

function clampStep(step) {
  const n = Number(step);
  if (!Number.isFinite(n)) return 1;
  return Math.min(ONBOARDING_STEP_COUNT, Math.max(1, Math.trunc(n)));
}

// Offline is read exactly the way adapters/today-adapter.js:483 reads it — a
// guarded navigator.onLine check in the ADAPTER (never in a view), honest
// `false` under node:test where navigator does not exist.
function isOffline() {
  try {
    return (typeof navigator !== 'undefined' && navigator && navigator.onLine === false);
  } catch (_) {
    return false;
  }
}

// Real workspace facts. Every field is nullable in the read model, so every
// read here is defensive and every absence renders as an honest "—"/"None yet"
// downstream, never a fabricated value.
function readWorkspaceFacts(workspace) {
  const artists = (workspace && Array.isArray(workspace.artists)) ? workspace.artists : [];
  const accountCount = artists.reduce(
    (sum, a) => sum + ((a && Array.isArray(a.enabledPlatforms)) ? a.enabledPlatforms.length : 0),
    0,
  );
  // Newest capture across the roster — `lastScrapedAt` is an ISO string per
  // artist on the workspace read model; null everywhere means no capture has
  // ever run, which is a real state, not an error.
  let lastCaptureAt = null;
  for (const a of artists) {
    const iso = a && a.lastScrapedAt;
    if (!iso) continue;
    if (!lastCaptureAt || String(iso) > String(lastCaptureAt)) lastCaptureAt = iso;
  }
  const user = (workspace && workspace.user) || null;
  return {
    workspaceName: (workspace && workspace.name) || null,
    userName: (user && user.name) || null,
    userRole: (user && user.role) || null,
    artistCount: artists.length,
    accountCount,
    lastCaptureAt,
    lastCaptureLabel: lastCaptureAt ? formatScrapeAge(lastCaptureAt) : null,
  };
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

// ── the three steps (U9-R14: at most 3, every action a REAL existing
// affordance, never a parallel CRUD) ───────────────────────────────────────
//
// Accent budget: exactly ONE `kind: 'primary'` control is reachable per
// rendered step. A step that carries its own setup action owns the accent and
// the footer's Next renders neutral; a step with nothing to do (or only a
// quiet link) hands the accent to the footer. The view reads `step.action` and
// `step.nextIsPrimary` — it never decides this itself.
function buildSteps(facts, profile) {
  const workspaceWord = t('workspace', profile);

  const step1 = {
    id: 'orientation',
    index: 1,
    title: 'What this app does',
    lede: 'Fanmetrics captures the public metrics your connected accounts already '
      + 'publish, keeps that history on this machine, and reports what changed. It never '
      + 'posts, replies, or edits anything on your behalf.',
    facts: [
      { label: workspaceWord, value: facts.workspaceName || 'Not named yet', mono: false },
      { label: 'Local user', value: facts.userName || 'Not set', mono: false },
      { label: 'Role', value: facts.userRole || 'Not set', mono: false },
    ],
    action: null,
    note: '',
  };

  // Step 2's branch is the honest read of what setup is actually missing.
  //
  // The zero-artist branch is the app's genuine NEVER-CONFIGURED condition, so
  // it renders through the ratified shared grammar (section-grammar.js's
  // guidedEmpty: condition → consequence → one action) rather than a bespoke
  // block. `kind: 'guided'` tells the view to render that grammar INSTEAD of
  // the lede, so the same sentence is never said twice on one step.
  let step2Lede;
  let step2Action;
  if (facts.artistCount === 0) {
    step2Lede = '';
    step2Action = {
      label: 'Add an artist',
      action: 'open-add-artist',
      route: null,
      section: null,
      kind: 'guided',
      iconName: 'users',
      guidedTitle: 'No artist yet',
      guidedBody: 'Nothing is captured until an artist exists. Add one, then attach the '
        + 'platform accounts it publishes from.',
    };
  } else if (facts.accountCount === 0) {
    step2Lede = `This ${workspaceWord.toLowerCase()} has ${plural(facts.artistCount, 'artist', 'artists')} `
      + 'but no platform accounts attached, so there is nothing to capture from yet.';
    // W3 LIVE-QA (finding 7): Connections is its OWN route — it stopped being a
    // Settings section, so `isSettingsSection('connections')` is false and this
    // deep link landed on Settings' default section instead. Retargeted to
    // route 'connections', matching the four Wave-3 retargets and step 3's own
    // action just below.
    step2Action = { label: 'Open Connections', action: 'route', route: 'connections', kind: 'primary', iconName: 'link' };
  } else {
    step2Lede = `This ${workspaceWord.toLowerCase()} already has ${plural(facts.artistCount, 'artist', 'artists')} `
      + `and ${plural(facts.accountCount, 'platform account', 'platform accounts')} attached. `
      + 'Nothing further is required here.';
    // Finding 7, same defect on the satisfied branch.
    step2Action = { label: 'Manage connections', action: 'route', route: 'connections', kind: 'quiet', iconName: 'link' };
  }
  const step2 = {
    id: 'connect',
    index: 2,
    title: 'Add an artist, then connect accounts',
    lede: step2Lede,
    // Bare counts: the label already names the noun, so the value never
    // restates it (microcopy law — rows carry facts, not sentences).
    facts: [
      { label: t('roster', profile), value: String(facts.artistCount), mono: true },
      { label: 'Platform accounts', value: String(facts.accountCount), mono: true },
    ],
    action: step2Action,
    note: '',
  };

  const step3 = {
    id: 'capture',
    index: 3,
    title: 'When data appears',
    // U1.1 (audit F-00 / D14): "Data ▸ Collect" named a retired surface in
    // BOTH the lede and the action label. Onboarding is the one screen where
    // naming a screen that does not exist is unrecoverable — the reader has no
    // prior map of the app to correct it against — so the copy is rewritten to
    // name Connections, not just the button retargeted. `section` is dropped
    // with the route: Connections is a top-level route with no sub-section to
    // seed.
    lede: facts.lastCaptureAt
      ? 'Capture runs from Connections. History builds one capture at a time — a metric '
        + 'a platform does not publish stays absent rather than being estimated.'
      : 'Nothing is captured until a capture run finishes. Start the first one in '
        + 'Connections; until then every surface stays empty.',
    facts: [
      { label: 'Last capture', value: facts.lastCaptureLabel || 'No capture yet', mono: true },
      { label: 'History', value: 'Stored on this machine', mono: false },
    ],
    action: { label: 'Open Connections', action: 'route', route: 'connections', kind: 'quiet', iconName: 'download' },
    note: 'Every surface reads that same captured history. Nothing is fetched from a '
      + 'platform while you look at a screen.',
  };

  // A step whose own action already spends the accent ('primary' or the
  // guidedEmpty CTA, which section-grammar.js renders as `btn primary`) hands
  // the footer a NEUTRAL Next; a step with no action, or only a quiet link,
  // gives the accent to the footer. Exactly one accent control per step.
  const spendsAccent = (a) => !!(a && (a.kind === 'primary' || a.kind === 'guided'));
  return [step1, step2, step3].map((s) => ({ ...s, nextIsPrimary: !spendsAccent(s.action) }));
}

// "Skip that names exactly what will be missing" (U9-R14). Never a generic
// "you can do this later" — it names the consequence of the CURRENT state.
function buildSkipNote(facts) {
  if (facts.artistCount === 0) {
    // U-90 (RUL-07): 'Timeline' named a surface that no longer exists — the
    // route is deleted and its calendar views live inside Content now. A skip
    // note whose whole job is to name the consequence must name surfaces the
    // reader can actually open.
    return 'Skipping leaves the workspace empty: Today, Explore, Music and Content have '
      + 'nothing to show until an artist is added.';
  }
  if (facts.accountCount === 0) {
    return 'Skipping leaves every artist without a platform account, so no metric is '
      + 'captured and every surface stays empty.';
  }
  if (!facts.lastCaptureAt) {
    return 'Skipping is safe — setup is complete. No capture has run yet, so surfaces stay '
      + 'empty until the first one finishes.';
  }
  return 'Skipping is safe — setup is complete and capture history already exists.';
}

// The login half. Labels + the inert contract only: no credential field value
// is ever placed on this VM, read from it, or returned by it.
function buildLogin(offline) {
  return {
    // Product brand, never org identity (CLAUDE.md non-negotiable).
    product: 'Fanmetrics',
    title: 'Sign in',
    // Portal doctrine stated as fact, dry-plain (U9-R13).
    doctrine: 'An org admin creates accounts in the web portal. The portal emails a link '
      + 'that sets the password. This app then signs in against that portal account store.',
    fields: [
      { id: 'onb-login-email', label: 'Email', type: 'email', autocomplete: 'username', inputmode: 'email', placeholder: 'you@example.com' },
      { id: 'onb-login-password', label: 'Password', type: 'password', autocomplete: 'current-password', inputmode: null, placeholder: '' },
    ],
    submitLabel: 'Sign in',
    // Condition → consequence. One line, no caption block.
    inertNote: 'Sign-in is managed on the web portal. Not connected yet.',
    recoveryNote: 'Lost passwords are reset from the portal, not from this app.',
    offlineNote: offline ? 'No network, so the portal could not be reached even once sign-in is wired.' : '',
  };
}

// ── the 14-state set on these two surfaces (Q17; brief §6 requires the
// reasoning be readable, not just the omission) ────────────────────────────
//
// RENDERED by the FLOW:
//   populated ............ the flow itself.
//   never configured ..... no artist, or no platform account, or no capture —
//                          each branch teaches its own next step (Q24).
//   initial loading ...... boot has not resolved the workspace read model yet
//                          → static skeleton, no shimmer.
//   offline .............. navigator.onLine === false.
//   fatal error .......... boot finished and the workspace read model still
//                          resolved to nothing.
//
// RENDERED by LOGIN: populated (the inert form) · initial loading · offline.
// The sign-in screen reads NO data — it has no workspace dependency at all —
// so the fatal rung and every never-configured branch are structurally
// unreachable there, and it renders the form regardless of workspace state.
//
// CANNOT OCCUR on these two surfaces, with the reason:
//   refresh with stale data — neither surface polls or refetches; there is no
//     second load that could leave prior data on screen.
//   valid zero / quiet ..... "zero" here IS never-configured (a workspace with
//     no artists), so a separate quiet state would say the same thing twice.
//   no filter results ...... no filter, sort or search control exists.
//   no capture yet ......... surfaced as a FACT on step 3 ("No capture yet"),
//     not as a screen state — the screen is not a data surface.
//   sparse / partial ....... nothing is aggregated, so there is no partial
//     window to disclose.
//   stale / delayed ........ the facts are read live from the already-loaded
//     workspace VM on every render; they cannot go stale relative to it.
//   private / permission ... no per-platform permission is consulted; the
//     workspace VM is local.
//   unsupported ............ capability doctrine applies to per-platform
//     metrics; this surface renders none.
//   recoverable section error — there are no independently-loading sections to
//     fail; a workspace-load failure is whole-screen, i.e. the fatal rung.
export function buildOnboardingVM(ctx = {}, opts = {}) {
  const workspace = ctx.workspace || null;
  // `opts.booting` carries the shell's own initial-boot flag (state.loading),
  // handed in by this screen's registerScreen render lambda. It is NOT read off
  // ctx because `loading` is declared in GLOBAL_CTX_KEYS but is not actually
  // threaded onto ctx by buildCtx() today (the same already-documented posture
  // as `appVersion` — see ctx/build-ctx.js's GLOBAL_CTX_KEYS header). ctx.loading
  // is still consulted so this keeps working, unchanged, the moment that
  // threading gap is closed by whoever owns ctx/build-ctx.js. Without this the
  // first paint of a dev-switched boot would show the FATAL rung for the split
  // second before the workspace read model resolves — a false alarm, and exactly
  // the "never claim what the data does not back" failure in reverse.
  const loading = !!(opts.booting || ctx.loading || ctx.routeLoading);
  const offline = isOffline();
  const facts = readWorkspaceFacts(workspace);
  const profile = ctx.profile || null;

  let state = 'ready';
  if (loading) state = 'loading';
  else if (!workspace) state = 'fatal';

  const stepIndex = clampStep(opts.step);
  const steps = buildSteps(facts, profile);

  return {
    state,               // 'loading' | 'fatal' | 'ready'
    offline,
    provenance: 'read-model',
    facts,
    profile,
    stepIndex,
    stepCount: ONBOARDING_STEP_COUNT,
    steps,
    step: steps[stepIndex - 1] || steps[0],
    isLastStep: stepIndex === ONBOARDING_STEP_COUNT,
    skipNote: buildSkipNote(facts),
    landingRoute: landingRouteFor(profile),
    login: buildLogin(offline),
  };
}
