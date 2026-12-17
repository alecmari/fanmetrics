// layout/status-rail.js — LF-1: the unified status rail.
//
// Owner live finding, verbatim: "the scraping bar and the notification bar is
// really bad... the old one and its not animated, and doesnt fit the new
// theme at all. Gets confusing sometimes when they overlap."
//
// The "old" scrape bar was `state.notice` text ("Refreshing scrape data…" /
// "Scrape cancelled." / "Data collection complete…") rendered through the
// plain, non-animated `.reset-banner` strip at the top of the page (app.js) —
// a component that predates the Signal theme refresh and carries no motion,
// no determinate progress, and no relationship at all to the toast stack
// (core/toast.js, bottom-right) that ALSO fires for scrape completion. Two
// unrelated, unstyled-for-Signal surfaces reporting the same event was the
// literal "overlap."
//
// The fix: ONE shared fixed strip (core/toast.js's root, reused verbatim —
// see `ensureStatusRailRoot`) where a persistent, Signal-styled scrape-
// progress card is the PINNED bottom layer while a scrape is active, and
// toast notifications (unchanged core/toast.js behavior) queue as siblings
// above it. app.js no longer sets `state.notice` for scrape start/cancel/
// complete — the card covers "in progress," and a toast (existing, already
// animated + themed) covers the terminal cancel/success/error moment.
//
// This module owns:
//   buildScrapeRailVM(activityData, scrapeSteps, scrapeTiming) — pure VM
//     builder (no DOM), honest: returns null when nothing is running.
//   renderScrapeStatusCard(vm) — pure HTML-string view (escapeHtml on every
//     interpolated field). Not used by the DOM-mount path below (which builds
//     nodes directly, mirroring core/toast.js's own textContent-only XSS
//     posture) — kept as a directly-testable, byte-for-byte escaping surface
//     and as a reference shape for any future consumer that wants a string.
//   updateScrapeStatusRail(vm) — DOM-imperative mount/update/remove, kept as
//     the LAST child of the shared rail root so it always stays pinned to the
//     fixed bottom edge while toasts insert above it (core/toast.js).

import { escapeHtml, formatElapsedClock } from '../lib.js';
import { ensureStatusRailRoot } from '../core/toast.js';
import { glassScan } from '../components/glass.js';
import { capFirst } from '../lib/text-case.js';

const CARD_ID = 'sa-scrape-status';

function _capitalize(s) {
  const str = String(s || '');
  return str ? capFirst(str) : str;
}

// Build the rail VM from the same live scrape state the rest of the shell
// already reads (activity pools + the per-run step map + the persistent
// per-platform clock — see app.js's updateScrapeTiming). Returns null when no
// run is in flight anywhere — the card is honestly ABSENT, never a stale or
// fabricated "0%" bar.
export function buildScrapeRailVM(activityData, scrapeSteps, scrapeTiming) {
  const a = activityData || {};
  const pools = [a.inFlight, a.platformsInFlight, a.commentsInFlight];
  const runs = [];
  for (const pool of pools) {
    if (Array.isArray(pool)) {
      for (const r of pool) if (r) runs.push(r);
    }
  }
  if (!runs.length) return null;

  // Distinct artist names — honest: never collapses two different artists
  // into one fabricated name.
  const names = Array.from(new Set(
    runs.map((r) => r.accountName).filter((n) => n && String(n).trim()),
  ));
  const title = names.length === 0
    ? 'Collecting data'
    : names.length === 1
      ? names[0]
      : `${names.length} artists`;

  // The first run that already has a live step (phase/current/total) tells us
  // we're past "connecting" and into real, countable progress. scrapeSteps is
  // keyed by runId (not platform), so any run with a step works.
  let step = null;
  let stepRun = null;
  for (const r of runs) {
    const s = (scrapeSteps && r.id != null) ? scrapeSteps[r.id] : null;
    if (s && typeof s === 'object' && s.phase) { step = s; stepRun = r; break; }
  }

  let phase = 'queued';
  let detail = null;
  let current = null;
  let total = null;
  let percent = null;

  if (step) {
    phase = 'running';
    const platformName = stepRun && stepRun.platform ? _capitalize(stepRun.platform) : null;
    const c = Number(step.current);
    const t = Number(step.total);
    if (Number.isFinite(c) && Number.isFinite(t) && t > 0) {
      current = c;
      total = t;
      percent = Math.max(0, Math.min(100, Math.round((c / t) * 100)));
      detail = platformName ? `${platformName} · ${step.phase}` : String(step.phase);
    } else {
      detail = platformName ? `${platformName} · ${step.phase}` : String(step.phase);
    }
  } else {
    detail = runs.length > 1 ? `${runs.length} accounts queued` : 'Connecting…';
  }

  // Earliest still-open persistent clock across every tracked platform —
  // survives the posts→comments run hand-off (app.js already owns this
  // bridging logic in updateScrapeTiming; we only read it here).
  const timing = scrapeTiming || {};
  let earliestStart = null;
  for (const key of Object.keys(timing)) {
    const entry = timing[key];
    if (entry && entry.startedAt != null) {
      if (earliestStart == null || entry.startedAt < earliestStart) earliestStart = entry.startedAt;
    }
  }
  const elapsedLabel = earliestStart != null ? formatElapsedClock(earliestStart) : null;

  return { phase, title, detail, percent, current, total, elapsedLabel };
}

// Pure HTML-string view. Every interpolated field (title/detail/elapsedLabel
// can all carry an account or artist display name — user-entered data) passes
// through escapeHtml, matching the convention every other renderer/social
// view uses for anything committed via innerHTML.
export function renderScrapeStatusCard(vm) {
  if (!vm) return '';
  const determinate = vm.percent != null;
  const barClass = determinate ? 'sa-status-bar' : 'sa-status-bar indeterminate';
  const fillStyle = determinate
    ? ` style="width:${Math.max(0, Math.min(100, Number(vm.percent) || 0))}%"`
    : '';
  const countHtml = (vm.current != null && vm.total != null)
    ? `<span class="sa-status-count mono">${escapeHtml(String(vm.current))}/${escapeHtml(String(vm.total))}</span>`
    : '';
  const elapsedHtml = vm.elapsedLabel
    ? `<span class="sa-status-elapsed mono">${escapeHtml(vm.elapsedLabel)}</span>`
    : '';
  const detailHtml = vm.detail
    ? `<div class="sa-status-detail">${escapeHtml(vm.detail)}${countHtml ? ` ${countHtml}` : ''}</div>`
    : '';
  return `<div id="${CARD_ID}" class="sa-status-card lg lg--overlay" data-glass role="status" aria-live="polite" data-phase="${escapeHtml(vm.phase)}"><div class="lg__content sa-status-card__content">`
    + `<div class="sa-status-head">`
    + `<span class="sa-status-spin" aria-hidden="true"></span>`
    + `<span class="sa-status-title">${escapeHtml(vm.title)}</span>`
    + elapsedHtml
    + `</div>`
    + detailHtml
    + `<div class="${barClass}"><span class="sa-status-bar-fill"${fillStyle}></span></div>`
    + `</div></div>`;
}

// Build the card's DOM directly (createElement + textContent, mirroring
// core/toast.js's own XSS posture — "written via textContent, never
// innerHTML, so no escaping is needed and no markup can be injected") and
// stash direct child references ON the card node so later updates never need
// a querySelector re-walk.
function _buildCard() {
  const card = document.createElement('div');
  card.id = CARD_ID;
  card.className = 'sa-status-card lg lg--overlay';
  card.setAttribute('data-glass', '');
  card.setAttribute('role', 'status');
  card.setAttribute('aria-live', 'polite');

  const content = document.createElement('div');
  content.className = 'lg__content sa-status-card__content';

  const head = document.createElement('div');
  head.className = 'sa-status-head';

  const spin = document.createElement('span');
  spin.className = 'sa-status-spin';
  spin.setAttribute('aria-hidden', 'true');

  const title = document.createElement('span');
  title.className = 'sa-status-title';

  const elapsed = document.createElement('span');
  elapsed.className = 'sa-status-elapsed mono';

  head.appendChild(spin);
  head.appendChild(title);
  head.appendChild(elapsed);

  const detail = document.createElement('div');
  detail.className = 'sa-status-detail';

  const count = document.createElement('span');
  count.className = 'sa-status-count mono';

  const bar = document.createElement('div');
  bar.className = 'sa-status-bar';

  const fill = document.createElement('span');
  fill.className = 'sa-status-bar-fill';
  bar.appendChild(fill);

  content.appendChild(head);
  content.appendChild(detail);
  content.appendChild(bar);
  card.appendChild(content);

  // Direct refs — no querySelector needed for updates.
  card._elapsedEl = elapsed;
  card._titleEl = title;
  card._detailEl = detail;
  card._countEl = count;
  card._barEl = bar;
  card._fillEl = fill;
  return card;
}

function _applyVm(card, vm) {
  card.dataset.phase = vm.phase;
  card._titleEl.textContent = vm.title || '';
  card._elapsedEl.textContent = vm.elapsedLabel || '';

  // Detail text + the optional "current/total" mono count, kept as two
  // separate text/element children of .sa-status-detail (never rebuilt via
  // innerHTML — see _buildCard's XSS posture note above).
  while (card._detailEl.firstChild) card._detailEl.removeChild(card._detailEl.firstChild);
  if (vm.detail) {
    card._detailEl.appendChild(document.createTextNode(vm.detail));
    if (vm.current != null && vm.total != null) {
      card._detailEl.appendChild(document.createTextNode(' '));
      card._countEl.textContent = `${vm.current}/${vm.total}`;
      card._detailEl.appendChild(card._countEl);
    }
  }

  const determinate = vm.percent != null;
  if (card._barEl.classList) card._barEl.classList.toggle('indeterminate', !determinate);
  card._fillEl.style.width = determinate ? `${Math.max(0, Math.min(100, Number(vm.percent) || 0))}%` : '';
}

// DOM-imperative mount/update/remove. Kept as the LAST child of the shared
// rail root (core/toast.js's ensureStatusRailRoot) so it stays pinned to the
// fixed bottom edge; core/toast.js's showToast inserts new toasts BEFORE this
// node when present, so notifications always queue visually above it.
//
// Updates the existing node's fill width IN PLACE (never recreates the node
// once mounted) so the CSS width transition (95-status-rail.css) actually
// animates between ticks — recreating the node every ~200-250ms coalesced
// tick (app.js's scheduleStepRerender) would give the fill nothing to
// transition FROM, which is exactly the "not animated" defect this rebuild
// fixes.
export function updateScrapeStatusRail(vm) {
  if (typeof document === 'undefined') return;
  const root = ensureStatusRailRoot();
  if (!root) return;
  let card = document.getElementById(CARD_ID);

  if (!vm) {
    if (card && card.parentNode) card.parentNode.removeChild(card);
    return;
  }

  if (!card) {
    card = _buildCard();
    root.appendChild(card);
    try { glassScan(); } catch (_) { /* status remains usable without glass */ }
  }
  _applyVm(card, vm);
}
