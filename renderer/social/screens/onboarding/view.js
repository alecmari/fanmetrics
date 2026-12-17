// screens/onboarding/view.js — the first-run flow (unit 9, bucket O; U9-R14).
//
// Narrative register, at most THREE steps, every action a link into a REAL
// existing affordance (`open-add-artist`, Settings ▸ Connections, Data ▸
// Collect) — never a parallel CRUD built for onboarding's own sake. Visible
// step position, Back/Next, and a Skip that names exactly what will be missing
// given the CURRENT workspace state.
//
// This screen does NOT rewrite, wrap or absorb any existing never-configured
// state (U9-R14, Q24's second half): the zero-artist artist-switcher tile,
// Today's first-run branch, and every screen's own guidedEmpty keep teaching
// their own setup. Nothing was deleted for this flow to exist.
//
// Pure HTML-string render: no DOM, no window.api, no fetch, no state mutation.
// Every interpolated string passes through escapeHtml(); actions are delegated
// `data-action` attributes only (no inline on*).
//
// ONE display anchor for the whole screen: `.onb-anchor`, which carries the
// active step's title. 2026-09-24 optimize-16: set in the 1.5 display style
// (Hanken Grotesk, display weight) — styles/20-onboarding.css no longer sets
// `--font-display` anywhere.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import {
  guidedEmpty,
  loadingRows,
  fatalPanel,
  offlineNote,
} from '../../components/section-grammar.js';

// Step position: a mono count plus a non-interactive tick rail. No progress
// animation, no count-up — the rail is static geometry that redraws per step.
function _progress(vm) {
  const ticks = vm.steps.map((s) => {
    const stateClass = s.index < vm.stepIndex
      ? ' onb-tick--done'
      : (s.index === vm.stepIndex ? ' onb-tick--now' : '');
    return `<li class="onb-tick${stateClass}"></li>`;
  }).join('');
  return `
      <div class="onb-progress">
        <span class="onb-step-count">Step ${vm.stepIndex} of ${vm.stepCount}</span>
        <ol class="onb-ticks" aria-hidden="true">${ticks}</ol>
      </div>`;
}

// Real workspace facts, mono where the value is a count/timestamp (Hanken for
// prose, JetBrains Mono for exact values — the type law).
function _facts(step) {
  if (!Array.isArray(step.facts) || step.facts.length === 0) return '';
  const rows = step.facts.map((f) => `
        <div class="onb-fact">
          <dt class="onb-fact-label">${escapeHtml(f.label)}</dt>
          <dd class="onb-fact-value${f.mono ? ' onb-fact-value--mono' : ''}">${escapeHtml(f.value)}</dd>
        </div>`).join('');
  return `<dl class="onb-facts">${rows}</dl>`;
}

// The step's own action. `guided` routes through the ratified never-configured
// grammar; `primary`/`quiet` render a single delegated control that carries the
// real deep-link dataset the app's own 'route' handler already reads
// (data-route + data-section — see app.js's 'route' branch).
function _stepAction(action) {
  if (!action) return '';
  if (action.kind === 'guided') {
    return guidedEmpty({
      iconName: action.iconName || 'users',
      title: action.guidedTitle || '',
      body: action.guidedBody || '',
      ctaLabel: action.label,
      ctaAction: action.action,
      ctaRoute: action.route || '',
    });
  }
  const routeAttr = action.route ? ` data-route="${escapeHtml(action.route)}"` : '';
  const sectionAttr = action.section ? ` data-section="${escapeHtml(action.section)}"` : '';
  const cls = action.kind === 'primary' ? 'btn primary onb-action' : 'btn ghost sm onb-action';
  const glyph = action.iconName ? icon(action.iconName, { size: 13 }) : '';
  return `
      <button type="button" class="${cls}" data-action="${escapeHtml(action.action)}"${routeAttr}${sectionAttr}>
        ${glyph}<span>${escapeHtml(action.label)}</span>
      </button>`;
}

function _footer(vm) {
  const back = vm.stepIndex > 1
    ? `<button type="button" class="btn ghost sm onb-back" data-action="onboarding-back">${icon('chevron-left', { size: 13 })}<span>Back</span></button>`
    : '';
  const nextCls = vm.step.nextIsPrimary ? 'btn primary onb-next' : 'btn onb-next';
  const nextLabel = vm.isLastStep ? 'Finish' : 'Next';
  const nextAction = vm.isLastStep ? 'onboarding-finish' : 'onboarding-next';
  const next = `<button type="button" class="${nextCls}" data-action="${escapeHtml(nextAction)}">`
    + `<span>${escapeHtml(nextLabel)}</span>${icon('chevron-right', { size: 13 })}</button>`;
  return `
      <div class="onb-foot">
        <div class="onb-foot-nav">${back}${next}</div>
        <button type="button" class="btn ghost sm onb-skip" data-action="onboarding-skip">Skip setup</button>
      </div>
      <p class="onb-skip-note">${escapeHtml(vm.skipNote)}</p>`;
}

export function renderOnboarding(vm, _ctx = {}) {
  if (!vm) return '';

  // initial loading — static geometry only, no shimmer (the loading rule).
  if (vm.state === 'loading') {
    return `
    <div class="page onb-page" data-onb="flow">
      <section class="onb-measure">
        ${loadingRows({ rows: 4 })}
      </section>
    </div>`;
  }

  // fatal — the workspace read model resolved to nothing after boot finished.
  if (vm.state === 'fatal') {
    return `
    <div class="page onb-page" data-onb="flow">
      <section class="onb-measure">
        ${fatalPanel({
          title: 'Workspace unavailable',
          // U1.1 copy fix (live-QA send-back 3): pointed at "Data ▸ Health".
          // Onboarding is the one screen where naming a screen that does not
          // exist is unrecoverable — the reader has no map of the app to
          // correct it against.
          body: 'The workspace could not be read, so setup cannot show what is already '
            + 'configured. Reopen the app; if it persists, check Connections for capture status.',
          retryAction: '',
        })}
      </section>
    </div>`;
  }

  const step = vm.step;
  const offline = vm.offline
    ? offlineNote('No network. Setup still works — capture just cannot run until you reconnect.')
    : '';
  // A guided step's grammar block IS its teaching sentence; rendering the lede
  // and the fact list beside it would restate the same condition twice.
  const isGuided = !!(step.action && step.action.kind === 'guided');
  const lede = (!isGuided && step.lede) ? `<p class="onb-lede">${escapeHtml(step.lede)}</p>` : '';
  const facts = isGuided ? '' : _facts(step);
  const note = (!isGuided && step.note) ? `<p class="onb-note">${escapeHtml(step.note)}</p>` : '';

  return `
    <div class="page onb-page" data-onb="flow" data-onb-step="${escapeHtml(String(vm.stepIndex))}">
      <section class="onb-measure" aria-labelledby="onb-anchor">
        ${_progress(vm)}
        <h1 class="onb-anchor" id="onb-anchor">${escapeHtml(step.title)}</h1>
        ${offline}
        ${lede}
        ${facts}
        ${_stepAction(step.action)}
        ${note}
        ${_footer(vm)}
      </section>
    </div>`;
}
