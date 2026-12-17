// boot/subscriptions.js — seam E6: the ONE place window.api.*.on*/onProgress
// push-subscriptions are wired at boot.
//
// Before this seam, initSocialApp() in app.js hosted all six subscriptions
// inline: activity.onUpdate, creative.model.status/onProgress,
// creative.onProgress, scrape.onProgress (wildcard), update.onStatus,
// storage.onHealth, and comments.onProgress. This module is the ONE source
// for that wiring now — initSocialApp awaits initSubscriptions({ ...hooks })
// once and nothing else registers these channels. initSubscriptions is async
// because the creative-model block awaits the initial status() fetch before
// subscribing to onProgress, exactly as it did inline in app.js.
//
// Zero behavior change — every handler body moved verbatim. The handlers
// mutate the SAME shared `state` singleton (imported from state/index.js,
// exactly as router/index.js does for seam E4) rather than a passed-in copy,
// so this stays wired to the one app-wide state reference (rule 1). The
// render/scheduling helpers those handlers call (render, refreshWorkspace,
// loadRouteData, scheduleActivityRefresh, syncElapsedTicker,
// scheduleStepRerender, scheduleCreativeChipRerender, loadCreativeStateForPost,
// _creativeThumbnailDataUrl, _mergeCreativeThumbIntoMap) all have OTHER call
// sites deep in app.js's dispatch/render internals (verified by grep before
// this seam), so rather than duplicate or drag that whole call graph across
// the module boundary, they're received as injected hooks — the same
// dependency-injection shape router/index.js's navigateTo() already uses for
// rerenderWithLoad.
//
// Singleton guard: initSubscriptions() is idempotent — a second call is a
// no-op — mirroring the module-scope `let _inited = false` guard the chart
// engines (components/chart-tooltip.js, components/chart-anim.js) use so
// boot can never double-subscribe a channel (e.g. under HMR or a defensive
// double-call).
import { state } from '../state/index.js';
import { showToast } from '../core/toast.js';

let _inited = false;

// 154-2 — the push side of the "restart to update" affordance. A downloaded
// update is silent otherwise: the Settings card only updates on the user's
// next visit there, and nothing on the status rail says a restart is even
// possible. This module-scope guard (mirrors the `_inited` singleton pattern
// just above) remembers the last downloaded version this session has already
// toasted for, so a repeat push of the SAME version — the main process resends
// its last known state on some reconnects — does not toast twice. A genuinely
// NEW version (e.g. two updates land back-to-back before either is installed)
// still gets its own toast.
let _lastToastedDownloadedVersion = null;

// hooks: {
//   render, scheduleActivityRefresh, loadCreativeStateForPost,
//   creativeThumbnailDataUrl, mergeCreativeThumbIntoMap,
//   scheduleCreativeChipRerender, syncElapsedTicker, scheduleStepRerender,
// }
export async function initSubscriptions(hooks = {}) {
  if (_inited) return;
  _inited = true;

  const {
    render,
    // 154-4/154-6 B1 · the region-scoped sibling of `render`. Same injected-hook
    // shape (app.js owns the renderer internals; this module only names the
    // regions a given PUSH actually moves). Falls back to the full render when
    // a caller has not supplied it, so this module can never stop painting.
    requestRender = render,
    scheduleActivityRefresh,
    loadCreativeStateForPost,
    creativeThumbnailDataUrl,
    mergeCreativeThumbIntoMap,
    scheduleCreativeChipRerender,
    syncElapsedTicker,
    scheduleStepRerender,
    handleBackfillFinished,
  } = hooks;

  if (window.api?.activity?.onUpdate) {
    window.api.activity.onUpdate(() => scheduleActivityRefresh());
  }

  // ONB-12 — the Stage 2A JSON→SQLite backfill pushes one 'start' and one
  // 'finish' event (electron/main.js forwarding bootstrap-import.js's
  // bootstrapEvents). Only 'finish' invalidates anything: surfaces read
  // mid-backfill either already show the honest in-progress state (via
  // today-adapter's loadBackfillStatus) or read stale-but-real prior data —
  // neither needs a refetch until there's something new to show. Reuses the
  // SAME refetch shape scheduleActivityRefresh's own boundary reload uses
  // (refreshWorkspace + loadRouteData + render), not a new mechanism.
  if (window.api?.importBootstrap?.onUpdate && typeof handleBackfillFinished === 'function') {
    window.api.importBootstrap.onUpdate((payload) => {
      if (!payload || payload.reason !== 'finish') return;
      handleBackfillFinished();
    });
  }

  // Embedded creative-analysis model install state. Pull initial status once,
  // then subscribe so the Settings progress bar and any first-run prompts in
  // the post drawer stay live without polling.
  if (window.api?.creative?.model) {
    try {
      const initial = await window.api.creative.model.status();
      if (initial) state.creativeModel = initial;
    } catch (err) {
      // Surface the error in the renderer console — silent failures here
      // would otherwise hide misconfigured IPC bindings (which is exactly
      // how the missing preload-channel table entry slipped past tests).
      // eslint-disable-next-line no-console
      console.error('[creative-model] status() rejected:', err && err.message ? err.message : err);
    }
    if (window.api.creative.model.onProgress) {
      window.api.creative.model.onProgress((status) => {
        if (!status || typeof status !== 'object') return;
        state.creativeModel = status;
        // The creative model's progress moves the Settings pane (route body)
        // only. It never moves the topbar, so the chrome is left alone — and
        // the per-host diff still refuses to write the route when the markup
        // did not actually change.
        if (state.route === 'settings') requestRender(['route']);
      });
    }
  }

  // Creative analysis progress — keep a lightweight per-post map for
  // calendar/dashboard chips.
  if (window.api?.creative?.onProgress) {
    window.api.creative.onProgress((payload) => {
      if (!payload || typeof payload !== 'object') return;
      const postId = payload.postId != null ? Number(payload.postId) : null;
      if (Number.isInteger(postId) && postId > 0) {
        const previous = state.creativeByPostId[postId] || {};
        const isWarningReceipt = payload.type === 'warning';
        const previousStatus = previous.status;
        const warningStatus = ['queued', 'running', 'pending', 'progress'].includes(previousStatus)
          ? previousStatus
          : 'running';
        const status = isWarningReceipt
          ? warningStatus
          : (payload.status || payload.type || 'running');
        const stage = isWarningReceipt
          ? previous.stage || null
          : (payload.stage !== undefined ? payload.stage : null);
        const preservesAnalysisTruth = payload.type === 'success' && (status === 'success'
          || status === 'ok'
          || status === 'complete');
        state.creativeByPostId = {
          ...state.creativeByPostId,
          [postId]: {
            ...previous,
            status,
            stage,
            ...(!preservesAnalysisTruth
              ? { finalValidationOk: false, qualityStatus: null, pipelineValidationOk: null }
              : {}),
            ...(preservesAnalysisTruth && typeof payload.finalValidationOk === 'boolean'
              ? { finalValidationOk: payload.finalValidationOk }
              : {}),
            ...(preservesAnalysisTruth && payload.qualityStatus !== undefined
              ? { qualityStatus: payload.qualityStatus }
              : {}),
            ...(preservesAnalysisTruth && typeof payload.pipelineValidationOk === 'boolean'
              ? { pipelineValidationOk: payload.pipelineValidationOk }
              : {}),
            at: payload.at || new Date().toISOString(),
          },
        };
        // When the run lands a fresh first-frame visual asset, fetch the
        // creative state once so the dashboard row can swap the platform
        // glyph for the new thumbnail without a full route reload. Bytes
        // never travel through the progress event — only the boolean signal
        // does.
        if (payload.type === 'success'
            && payload.hasVisualAsset === true
            && !state.creativeByPostId[postId]?.thumbnailDataUrl) {
          loadCreativeStateForPost({ id: postId }).then((creative) => {
            const thumb = creativeThumbnailDataUrl(creative);
            if (thumb) {
              mergeCreativeThumbIntoMap(postId, thumb);
              scheduleCreativeChipRerender();
            }
          }).catch(() => {});
        }
        // Lightweight re-render so chips update elsewhere.
        scheduleCreativeChipRerender();
      }
    });
  }

  // Subscribe to scrape:progress (wildcard) so we can surface structured
  // per-platform counters like "Instagram 7/20" while a scrape is running.
  if (window.api?.scrape?.onProgress) {
    window.api.scrape.onProgress(null, (payload) => {
      if (!payload || typeof payload !== 'object') return;
      const { runId, step, message } = payload;
      if (!runId) return;
      // Store BOTH the structured step (phase/current/total) AND the human
      // message. Most phases emit only a message ("Fetching comments…",
      // "Saving…"); without keeping it the row was stuck on "Starting…" for the
      // whole run. The view prefers a numeric step, then the message.
      const prev = state.scrapeSteps[runId] || {};
      state.scrapeSteps[runId] = {
        ...(step && typeof step === 'object' ? step : { phase: prev.phase, current: prev.current, total: prev.total }),
        message: message != null ? String(message) : prev.message,
        at: Date.now(),
      };
      // Make sure the per-second elapsed ticker is running even if the initial
      // activity 'start' event was missed — keeps each row's timer advancing.
      syncElapsedTicker();
      scheduleStepRerender();
    });
  }

  // Updater events stream in real time from the main process. We mirror the
  // payload verbatim into state so the Settings → App tab can render live
  // "Downloading… X%" without polling updaterStatus().
  if (window.api?.update?.onStatus) {
    window.api.update.onStatus((payload) => {
      if (!payload) return;
      // The live push ({ status, mode, percent?, version?, ... }) uses
      // `status`; the snapshot shape uses `state`. Normalize into the snapshot
      // shape so the Settings view can read one field regardless of source.
      const prev = state.updaterStatus || {};
      state.updaterStatus = {
        ...prev,
        mode: payload.mode || prev.mode || null,
        signed: typeof payload.signed === 'boolean' ? payload.signed : prev.signed,
        state: payload.status || payload.state || prev.state || 'idle',
        latestVersion: payload.version || prev.latestVersion || null,
        downloadUrl: payload.downloadUrl || prev.downloadUrl || null,
        percent: Number.isFinite(payload.percent) ? payload.percent : (payload.status === 'downloading' ? prev.percent || 0 : null),
        errorMessage: payload.status === 'error' ? (payload.message || 'Update failed.') : null,
      };
      // 154-2 — surface the downloaded→restart affordance the moment it
      // becomes true, rather than only whenever the user next opens Settings.
      // Text-only: the toast API's `opts.action` fires a caller-supplied
      // callback on click, not a data-action string, so it cannot route
      // through the same delegated 'settings-install-update' dispatch the
      // Settings button uses without a second, parallel call path into
      // window.api.app.installUpdate() — Settings already carries the real
      // button for that. Version-guarded so a resent push for the SAME
      // downloaded build does not toast again every time.
      const nowVersion = state.updaterStatus.latestVersion || null;
      if (state.updaterStatus.state === 'downloaded'
          && nowVersion
          && nowVersion !== _lastToastedDownloadedVersion) {
        _lastToastedDownloadedVersion = nowVersion;
        showToast('info', `Update v${nowVersion} ready — restart to install`);
      }
      render();
    });
  }

  // Subscribe to storage:health push events. ENOSPC / EMFILE / ENOMEM errors
  // set a sticky warning in the shell banner; a healthy report clears it. This
  // is the renderer side of the SA-004 write-guard — the banner is non-blocking
  // (no modal, no freeze) and uses the existing error-notice pattern.
  if (window.api?.storage?.onHealth) {
    window.api.storage.onHealth((payload) => {
      if (!payload || typeof payload !== 'object') return;
      const { code, file, op } = payload;
      const healthy = code === null && op === 'write-ok';
      if (healthy) {
        state.storageHealthWarning = null;
      } else if (code) {
        const codeStr = code ? String(code) : 'storage error';
        const opStr = op ? ` (${op})` : '';
        const fileStr = file ? ` — ${String(file).split('/').pop()}` : '';
        state.storageHealthWarning = `Storage warning: ${codeStr}${opStr}${fileStr}. Check available disk space.`;
      }
      render();
    });
  }

  // Subscribe to comments:progress push events. The payload is
  // { accountId, platform, message } — mirrors the scrape:progress channel but
  // scoped to the comment-scrape runner. We track the most-recent payload in
  // state.commentsProgress so the scrapers view can show a lightweight
  // "Scraping comments…" line per platform, consistent with the scrape:progress
  // per-row counters already wired via scrapeSteps.
  if (window.api?.comments?.onProgress) {
    window.api.comments.onProgress((payload) => {
      if (!payload || typeof payload !== 'object') return;
      state.commentsProgress = {
        accountId: payload.accountId || null,
        platform: payload.platform || null,
        message: payload.message != null ? String(payload.message) : null,
        at: Date.now(),
      };
      // Only re-render if the scrapers view is active — avoids thrashing other
      // routes on every comment step message.
      if (state.route === 'scrapers') scheduleStepRerender();
    });
  }
}
