import { icon } from '../icons.js';
import { escapeHtml, formatRelativeTime, getPlatformMeta, scrapeProgressPhrase, scrapePhaseLabel, cleanHandle, cleanUrl, cleanDisplayName, accountSourceUrl, humanizeRunError, formatElapsedClock, formatDurationHuman } from '../lib.js';
import { runRowGlyph, runStatusClass, runStatusLabel, scrapeTypeLabel, failedRunRoute } from '../components/run-row.js';

// ── E-19 / U3.4 (audit F-38): modality, focus entry, trap, focus return ─────
//
// SUPERSEDED CONTRACT. This panel used to declare itself role="complementary"
// with no focus trap, on the reasoning that it is a shell popover rather than
// a modal. But it renders an UNCONDITIONAL `.activity-backdrop` scrim over the
// whole route body (see renderActivityPanel below), and a scrim plus
// role="complementary" is a contradiction: nothing behind the scrim is
// reachable, so "beside the content" is not what the user is experiencing.
// The panel is therefore ALWAYS-COVERING and owes the full dialog contract —
// role="dialog", aria-modal="true", focus entry, a focus trap, Escape (owned
// by app.js's precedence chain) and focus returned to its opener.
//
// The whole mechanism — including the boot-eager, idempotent, no-DOM-guarded
// MutationObserver that used to live here — now lives in ONE place,
// core/overlay-modality.js, shared with the Journal dock and the `?` sheet.
// Importing it installs it. The heading keeps tabindex="-1" so it can take
// programmatic focus without becoming a tab stop.
import '../core/overlay-modality.js';
import { liveTimeHtml } from '../core/relative-time.js';

// Scrape-type token/label (B8 — matches the scrapers feed) now lives in
// components/run-row.js, shared with the Scrapers screen's embedded feed so
// the two surfaces can never disagree about what a run collected.
//
// cleanHandle / cleanUrl / cleanDisplayName now live in lib.js (shared with the
// scrapers adapter and post-history adapter — B7/B8 share the labeling rule).
//
// Uniform row label (B8): prefer the account @handle, then a stored label (drop
// the redundant "Platform · " prefix), then the platform name. Sweeps (no
// platform) name the artist. The platform brand glyph is the distinguisher, so
// the label never repeats the bare platform.
function runActor(run) {
  const isSweep = !run.platform;
  if (isSweep) return run.accountName || (run.accountId ? 'Artist sweep' : 'Workspace sweep');
  const handle = cleanHandle(run.platformUsername);
  if (handle) return handle;
  const displayName = cleanDisplayName(run.platformUsername, getPlatformMeta(run.platform).name);
  if (displayName) return displayName;
  const url = cleanUrl(run.platformUsername);
  if (url) return url;
  const label = run.platformLabel ? String(run.platformLabel).trim() : '';
  if (label.includes('·')) {
    const tail = label.split('·').pop().trim();
    return cleanHandle(tail) || tail || getPlatformMeta(run.platform).name;
  }
  if (label) return label;
  return getPlatformMeta(run.platform).name;
}

// Platform glyph (per-platform run) or a neutral grid mark for a full sweep —
// shared derivation (components/run-row.js) keeping this panel's classes.
function runGlyph(run) {
  return runRowGlyph(run.platform, 'panel');
}

// m:ss elapsed for an in-flight run comes from the shared lib.js
// formatElapsedClock, recomputed each render (the panel re-runs on the
// per-second in-flight re-render). null when no/invalid start.

// Live step detail for an in-flight run (B8). scrapeSteps is keyed by runId and
// only present when app.js threads it; degrades to null otherwise.
function liveStep(run, scrapeSteps) {
  const step = (scrapeSteps && run.id != null) ? scrapeSteps[run.id] : null;
  const startedAt = run && run.startedAt;
  if (step && typeof step === 'object') {
    if (step.phase && Number.isFinite(Number(step.current)) && Number.isFinite(Number(step.total))) {
      return scrapeProgressPhrase(step.phase, Number(step.current), Number(step.total), startedAt);
    }
    if (step.phase) return scrapePhaseLabel(step.phase);
  }
  // No step yet → a playful rotating warmup word (not a flat "Starting…").
  return scrapeProgressPhrase(null, null, null, startedAt);
}

// statusClass / statusLabel / scrapeTypeLabel are the shared run-row
// derivations (components/run-row.js), aliased locally to keep call sites.
const statusClass = runStatusClass;
const statusLabel = runStatusLabel;

// Title line: just the @handle (or artist for sweeps). The scrape-type token is
// rendered on the muted meta line instead of glued to the handle (otherwise it
// reads as one long username, e.g. "@DeliaMarshMusiccomments").
// 2026-09-24 optimize-16 (item 5): a URL-only username (YouTube Music stores
// the channel URL) is labelled by the artist name, else runActor's URL noun —
// the raw URL itself moves to the title= tooltip, never the visible text.
function runLine(run) {
  const src = run.platform ? accountSourceUrl(run.platformUsername) : '';
  const known = src && !cleanHandle(run.platformUsername) && run.accountName ? String(run.accountName) : '';
  const text = known || runActor(run);
  return src
    ? `<span title="${escapeHtml(src)}">${escapeHtml(text)}</span>`
    : escapeHtml(text);
}

function renderInFlightSection(inFlight, scrapeSteps) {
  if (!inFlight.length) return '';
  const rows = inFlight.map((run) => {
    const elapsed = formatElapsedClock(run.startedAt);
    const step = liveStep(run, scrapeSteps);
    // Meta line: live step if we have one, otherwise the start age; the elapsed
    // mm:ss timer trails. `step` is now always a phrase that already carries the
    // phase + progress (e.g. "Almost there · Comments 16/19") or a playful warmup
    // word, so we don't repeat a separate scrape-type token here.
    const metaParts = [step, elapsed].filter(Boolean);
    return `
      <div class="activity-row running">
        ${runGlyph(run)}
        <div class="activity-row-main">
          <div class="activity-row-title">${runLine(run)}</div>
          <div class="activity-row-meta">${escapeHtml(metaParts.join(' · '))}</div>
        </div>
        <span class="activity-status running"><span class="activity-spin" aria-hidden="true" style="animation-delay:-${Date.now() % 800}ms"></span>Running</span>
      </div>
    `;
  }).join('');
  // C2 (Phase 5, MOTION-SPEC:126): a live-dot on the section title so the
  // panel reads as an instrument readout while a scrape is running — the same
  // sig-dot-pulse motif as the sidebar's "N running" pill (shell.js), reusing
  // its wall-clock phase-sync trick (the panel re-renders on every activity
  // tick, which would otherwise restart the pulse each time). Narrow by
  // design: syncing rows + this one live count, nothing else in the panel.
  const pulseSync = ` style="--sig-pulse-delay:-${Date.now() % 2400}ms"`;
  return `
    <div class="activity-section">
      <div class="activity-section-title activity-section-title--live">
        <span class="activity-live-dot" aria-hidden="true"${pulseSync}></span>
        In flight (${inFlight.length})
      </div>
      ${rows}
    </div>
  `;
}

function renderRecentSection(runs, sweepsHere = false) {
  const finished = runs.filter((r) => r.status !== 'running');
  if (!finished.length) {
    return `
      <div class="activity-section">
        <div class="activity-section-title" title="The latest runs, whenever they happened — the counts above cover only the last 24 hours.">Recent runs · any age</div>
        ${/* U1.1 copy fix (live-QA send-back 1): this named "Data › Collect"
             and told the reader to "hit 'Collect now'". BOTH halves were
             wrong, and the second is the worse one. Data is retired, but even
             before that this device has no collect button to press: capture is
             collector-node based and READ-ONLY here (electron/capture/
             contract.js — manual by design), so the run history below is
             produced by the collector Mac, not by anything the reader can
             click. An empty state that hands out an instruction the user
             cannot follow is worse than one that simply says what is true.
             Condition → consequence → where to look, and no promised
             control. */''}
        ${/* r18-writing fix 6: this list holds THIS Mac's own runs, so a
             receiving Mac never fills it. Say which Mac this is. */''}
        <div class="activity-empty muted sm">${sweepsHere
          ? 'No sweeps recorded yet. They appear here after this Mac runs its first sweep.'
          : 'This Mac does not run sweeps, so none are listed here. The owner’s Mac runs them; Status shows when its numbers last arrived.'}</div>
      </div>
    `;
  }
  const rows = finished.slice(0, 20).map((run) => {
    const dur = formatDurationHuman(run.durationMs);
    const when = run.finishedAt || run.startedAt;
    // release-18: the age is a live <time> the shared ticker keeps current;
    // every part is escaped here, so the join below is already HTML.
    const typeLabel = scrapeTypeLabel(run.runType);
    const metaParts = [
      typeLabel ? escapeHtml(typeLabel) : null,
      when ? liveTimeHtml(when, { absent: formatRelativeTime(when) }) : escapeHtml('—'),
      dur ? escapeHtml(`${dur}`) : null,
    ].filter(Boolean);
    // §9: humanize the raw error for the visible line; preserve the full raw
    // string in title= for debugging. Platform name (when this is a per-platform
    // run) lets the sentence name the platform instead of "This platform".
    const error = run.status === 'failed' && run.errorMessage
      ? `<div class="activity-row-error" title="${escapeHtml(run.errorMessage)}">${escapeHtml(humanizeRunError(run.errorMessage, run.platform ? getPlatformMeta(run.platform).name : ''))}</div>`
      : '';
    // Migration 012 — FAILED rows are actionable, not just decoration:
    //   * the whole row routes to the fix surface (Settings › Connections for
    //     credential failures, Settings › Health otherwise), reusing the shell
    //     nav's data-action="route" handler (which also closes this panel);
    //   * an unacknowledged failure carries a small dismiss (×) button —
    //     data-action="activity-ack" wins over the row's route action because
    //     the dispatcher resolves the CLOSEST [data-action];
    //   * an acknowledged failure renders muted with an "Acknowledged" pill —
    //     it stays in the feed (history is honest) but stops shouting.
    const failed = run.status === 'failed';
    const acknowledged = failed && !!run.acknowledgedAt;
    const rowClasses = ['activity-row', statusClass(run.status), acknowledged ? 'acknowledged' : '']
      .filter(Boolean).join(' ');
    // Failed rows route to the FIX, not just the diagnosis: Connections holds
    // each account's session state, its last result and its reconnect
    // affordance. Shared derivation in components/run-row.js so this panel and
    // the Collect feed agree; U3.5 made that derivation route-shaped, so this
    // emits a plain `data-route` and no Settings sub-section id.
    const fixRoute = failed ? failedRunRoute(run.errorMessage) : null;
    const routeAttrs = failed
      ? ` data-action="route" data-route="${escapeHtml(fixRoute.route)}" title="${escapeHtml(fixRoute.title)}"`
      : '';
    const ackBtn = failed && !acknowledged && run.id != null
      ? `<button class="icon-btn xs activity-ack-btn" data-action="activity-ack" data-run-id="${escapeHtml(String(run.id))}" title="Dismiss this failure" aria-label="Dismiss failed run">${icon('close', { size: 12 })}</button>`
      : '';
    const statusCls = acknowledged ? 'acknowledged' : statusClass(run.status);
    const statusText = acknowledged ? 'Acknowledged' : statusLabel(run.status);
    return `
      <div class="${rowClasses}"${routeAttrs}>
        ${runGlyph(run)}
        <div class="activity-row-main">
          <div class="activity-row-title">${runLine(run)}</div>
          <div class="activity-row-meta">${metaParts.join(' · ')}</div>
          ${error}
        </div>
        <span class="activity-row-side">
          <span class="activity-status ${statusCls}">${escapeHtml(statusText)}</span>
          ${ackBtn}
        </span>
      </div>
    `;
  }).join('');
  return `
    <div class="activity-section">
      <div class="activity-section-title" title="The latest runs, whenever they happened — the counts above cover only the last 24 hours.">Recent runs · any age</div>
      ${rows}
    </div>
  `;
}

// `opts.scrapeSteps` (optional, keyed by runId) lets in-flight rows show the
// live "<phase> <cur>/<total>" detail; absent → rows still show elapsed + age.
export function renderActivityPanel(activity, opts = {}) {
  const data = activity || { runs: [], inFlight: [], failedLast24h: 0, successLast24h: 0, generatedAt: null };
  const scrapeSteps = (opts && opts.scrapeSteps) || {};
  const generated = data.generatedAt
    ? liveTimeHtml(data.generatedAt, { kind: 'words', absent: formatRelativeTime(data.generatedAt) })
    : escapeHtml('just now');

  // R2-18: build a tooltip listing the distinct failing platform labels from the
  // recent run list so "N failed" is not a dead number. The runs already carry
  // platformLabel (from the activity adapter's mapRun); we collect distinct
  // non-null labels from failed runs and surface them in title= for debugging.
  // Migration 012: acknowledged failures are excluded — they no longer count
  // toward failedLast24h, so listing them here would contradict the number.
  const failedLabels = data.failedLast24h && Array.isArray(data.runs)
    ? [...new Set(
        data.runs
          .filter((r) => r.status === 'failed' && !r.acknowledgedAt && r.platformLabel)
          .map((r) => r.platformLabel),
      )]
    : [];
  const failedTitleAttr = failedLabels.length
    ? ` title="${escapeHtml('Failed: ' + failedLabels.join(', '))}"`
    : '';

  // Migration 012 — one-click "Dismiss all failed" when there are live (un-
  // acknowledged) failures. data-before pins the ack to the snapshot the user
  // is looking at (runs started AFTER this render are not silently swallowed).
  const dismissAll = data.failedLast24h
    ? `<button class="activity-ack-all" data-action="activity-ack-all-failed" data-before="${escapeHtml(data.generatedAt || '')}" title="Dismiss all failed runs from this list">Dismiss all failed</button>`
    : '';

  // ── U5.9 (audit F-42) · THE PANEL IS A TRANSIENT-PLANE SURFACE ───────────
  //
  // "Activity is the unchanged 1.0.2 drawer." It was: an opaque --surface card
  // with a --border-2 hairline and a bespoke shadow, declared in 00-base.css,
  // while every other summoned surface in the product had moved onto the glass
  // register. It now carries the REAL stack — `lg lg--overlay lg--sheet` plus
  // the `data-glass` attribute, which is not decoration: components/glass.js's
  // scan selector is `.lg[data-glass]`, and a `.lg` without it is a surface the
  // engine never mounts (live capture bug B-2, fixed for the menus at
  // 0ef31452 — not repeated here). `.lg--sheet` is U5.5's lg rung, and this is
  // one of its first three consumers.
  //
  // THE OPAQUE INNER PLATE. Every text-bearing node — head, meta, run rows,
  // ack buttons — sits inside the single `.lg__content` wrapper (z7). The
  // engine inserts its six material layers ahead of it as siblings, so content
  // outside the wrapper would be painted over by the tint, gloss and rim, and
  // 96-glass.css's law (no text over translucency) would be broken structurally
  // rather than by a colour. The overlay tier's plate lift (+.40, clamped) is
  // what makes the history legible at every Material-slider position.
  //
  // THE ARIA IS FROZEN (Wave 3, core/overlay-modality.js): role="dialog",
  // aria-modal="true" and aria-label="Activity" are byte-pinned by
  // tests/u59-transient-family.test.js. This unit is OPTICAL — it adds classes
  // and one wrapper, and changes no attribute the modality engine reads.
  return `
    <div class="activity-backdrop" data-action="close-activity"></div>
    <aside class="activity-panel lg lg--overlay lg--sheet" data-glass role="dialog" aria-modal="true" aria-label="Activity">
      <div class="lg__content">
        <header class="activity-head">
          <div class="activity-title activity-head-title" tabindex="-1">
            ${icon('clock', { size: 16 })}
            <span>Activity</span>
          </div>
          <button class="icon-btn" data-action="close-activity" aria-label="Close activity panel">
            ${icon('close', { size: 14 })}
          </button>
        </header>
        <div class="activity-meta">
          <span class="activity-meta-window">Last 24h:</span>
          <span>${data.successLast24h} ok</span>
          <span class="dot-sep">·</span>
          <span class="${data.failedLast24h ? 'activity-meta-bad' : ''}"${failedTitleAttr}>${data.failedLast24h} failed</span>
          ${dismissAll}
          <span class="muted sm" style="margin-left:auto">Refreshed ${generated}</span>
        </div>
        <div class="activity-body" data-scroll-preserve="activity-body">
          ${renderInFlightSection(data.inFlight, scrapeSteps)}
          ${renderRecentSection(data.runs, !!(opts && opts.sweepsHere))}
        </div>
      </div>
    </aside>
  `;
}

// The number of DISTINCT platforms currently running. A "Refresh all" sweep
// creates ONE umbrella run (run.platform == null) plus N per-platform child
// runs that live in platformsInFlight (and a later comments wave in
// commentsInFlight). Counting top-level inFlight alone would only ever see the
// umbrella (1), so we union the platform values across all three pools and
// count the distinct ones, ignoring the null-platform umbrella. If only a
// platform-less umbrella exists (no children spawned yet) we report 1 so the
// surface still reads as running.
export function activityRunningCount(activity) {
  if (!activity) return 0;
  const pools = [activity.inFlight, activity.platformsInFlight, activity.commentsInFlight];
  const platforms = new Set();
  let sawUmbrella = false;
  for (const pool of pools) {
    if (!Array.isArray(pool)) continue;
    for (const run of pool) {
      if (!run) continue;
      if (run.platform) platforms.add(run.platform);
      else sawUmbrella = true;
    }
  }
  if (platforms.size > 0) return platforms.size;
  return sawUmbrella ? 1 : 0;
}

export function activityBadgeCount(activity) {
  return activityRunningCount(activity);
}
