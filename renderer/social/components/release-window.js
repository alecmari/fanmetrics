// components/release-window.js — the release window block (DESIGN-1.6
// decision 19, §1.5 "One labelled button (Release window)"; unit 1.5,
// optimize-16 w1e 2026-09-25).
//
// FOR THE RELEASE PAGE (unit 2.3 wires it). Two entry points:
//
//   releaseWindowBlock(ctx, releaseId)  → HTML. Reads the component's own
//       cache; on a miss it starts the read (window.api.v2.releaseWindows.get)
//       and repaints through ctx._render() when the answer lands. Put it
//       where the release header's "Release window" button leads.
//
//   releaseWindowButton(ctx, releaseId) → the header's ONE labelled button
//       ("Set release window" / "Release window · Day 12 of 28"), which
//       toggles the block's editor (data-action="rw-edit"). It also starts
//       the read on a cache miss (disabled while reading). It returns ''
//       (no button) for a release that came out before tracking began, and
//       for a reader Mac (ctx.collectRole === 'reader': "Readers see neither
//       create nor repair doors", §5 release page).
//
//   renderReleaseWindow(entry, opts)    → pure render of one cache entry, for
//       tests and for a caller that already holds the VM.
//
// What the block says, in order of precedence:
//   · couldn't read            "Couldn't read the release window · Retry"
//   · came out before tracking "No release window: came out before tracking began"
//   · a live window            running  "Day 12 of 28 · May 8 – Jun 4 · #tag"
//                              upcoming "Starts in 5 days · …"
//                              ended    "Ended Jun 4 · …" + [Launch recap]
//                              gone     "The release this window was for is no
//                                        longer in the catalog."
//   · no window                "No release window" + [Set release window…]
//                              + "Suggested: first 28 days (May 8 – Jun 4).
//                                 Nothing is saved until you set it."
//   · a legacy Campaign        "Campaign mode ran for this release: …"
//                              + [Convert to release window] (owner's choice).
//                              A campaign whose marker is not one hashtag
//                              (the old lens took free text, e.g. "Blue
//                              Skies") opens the editor prefilled with the
//                              reason instead of failing quietly.
//
// A reader Mac sees the saved window and its Launch recap, never Set /
// Change / Clear / Convert (and the actions refuse too).
//
// The editor prefills from the live window, else the legacy campaign, else
// the suggestion — as FIELD VALUES only. Save is the only write.
//
// Motion: the editor opens with the smooth spring (height via grid rows,
// opacity), Reduce Motion fades. Numbers never tween.

import { canWriteOwnerData } from '../state/collect-role.js';
import { escapeHtml } from '../lib.js';
import { fmtDay } from '../lib/passport-format.js';
import { registerActions } from '../core/events.js';
import { showToast } from '../core/toast.js';
import { whereThisLives } from './where-this-lives.js';
import {
  loadReleaseWindowVM,
  saveReleaseWindow,
  clearReleaseWindowFor,
  validateWindowDraft,
  windowWords,
  fmtSpan,
  RECAP_PRESET_ID,
} from '../adapters/release-window-adapter.js';

// accountId:releaseId → { status, vm, editing, draft, busy, error, loading }
const _cache = new Map();

function _key(accountId, releaseId) { return `${accountId}:${releaseId}`; }

/** For tests: drop every cached entry. */
export function _resetReleaseWindowCache() { _cache.clear(); }

/** releaseWindowEntry(accountId, releaseId) → the cached entry or null. */
export function releaseWindowEntry(accountId, releaseId) {
  return _cache.get(_key(accountId, releaseId)) || null;
}

async function _load(ctx, accountId, releaseId) {
  const k = _key(accountId, releaseId);
  const prev = _cache.get(k) || {};
  _cache.set(k, { ...prev, status: prev.vm ? prev.status : 'loading', loading: true });
  const vm = await loadReleaseWindowVM(accountId, releaseId);
  const cur = _cache.get(k) || {};
  _cache.set(k, { ...cur, status: vm.status, vm, loading: false });
  if (ctx && typeof ctx._render === 'function') ctx._render();
}

// PLAN-SYNC U9: release windows travel in editions — a reader (by membership
// or by the edition service) never edits one.
function _isReader(ctx) { return !canWriteOwnerData(ctx || {}); }

// The cached entry, starting the read on a miss.
function _ensure(ctx, accountId, releaseId) {
  const k = _key(accountId, releaseId);
  let entry = _cache.get(k);
  if (!entry) {
    entry = { status: 'loading', loading: true };
    _cache.set(k, entry);
    _load(ctx, accountId, releaseId);
  }
  return entry;
}

/** releaseWindowBlock(ctx, releaseId, opts) → HTML; starts the read on a cache miss. */
export function releaseWindowBlock(ctx, releaseId, opts = {}) {
  const accountId = ctx && ctx.activeArtistId;
  if (!accountId || !releaseId) return '';
  const entry = _ensure(ctx, accountId, releaseId);
  return renderReleaseWindow(entry, { releaseId, reader: _isReader(ctx), ...opts });
}

/**
 * releaseWindowButton(ctx, releaseId) → the header's one labelled button, or
 * '' when there must be no door (before tracking; a reader Mac).
 */
export function releaseWindowButton(ctx, releaseId) {
  const accountId = ctx && ctx.activeArtistId;
  if (!accountId || !releaseId || _isReader(ctx)) return '';
  const entry = _ensure(ctx, accountId, releaseId);
  return renderReleaseWindowButton(entry, { releaseId });
}

/** renderReleaseWindowButton(entry, { releaseId, reader }) → HTML. Pure. */
export function renderReleaseWindowButton(entry, { releaseId, reader = false, now = null } = {}) {
  if (reader || !releaseId) return '';
  const vm = entry && entry.vm;
  const w = vm && vm.window;
  // "came out before tracking began … and the button is hidden" (§5 release page).
  if (!w && vm && vm.beforeTracking) return '';
  const rid = escapeHtml(String(releaseId));
  if (!vm) {
    return `<button type="button" class="btn rw-btn" data-release-id="${rid}" disabled aria-busy="true">Release window</button>`;
  }
  if (entry.status === 'unavailable' || entry.status === 'error') return '';
  const words = w ? windowWords(w, now ? { now } : {}).status : '';
  const label = w ? 'Release window' : 'Set release window';
  return `<button type="button" class="btn rw-btn${w && w.state === 'running' ? ' is-live' : ''}" data-action="rw-edit" data-release-id="${rid}"
    aria-expanded="${entry.editing ? 'true' : 'false'}">${label}${words ? ` <span class="rw-btn__s">· ${escapeHtml(words)}</span>` : ''}</button>`;
}

function _draftFrom(vm) {
  if (vm && vm.window) return { startDay: vm.window.startDay, endDay: vm.window.endDay, hashtag: vm.window.hashtag || '' };
  if (vm && vm.legacy) return _legacyDraft(vm.legacy);
  if (vm && vm.suggestion) return { startDay: vm.suggestion.startDay, endDay: vm.suggestion.endDay, hashtag: '' };
  return { startDay: '', endDay: '', hashtag: '' };
}

function _legacyDraft(l) {
  return { startDay: l.startDay, endDay: l.endDay, hashtag: l.hashtag || '', source: 'converted-campaign' };
}

// The reason a legacy campaign can't convert as it stands, in the owner's words.
function _legacyProblem(l, check) {
  const tag = String((l && l.hashtag) || '').trim();
  if (tag && !validateWindowDraft({ startDay: l.startDay, endDay: l.endDay, hashtag: '' }).ok) return check.error;
  if (tag && !validateWindowDraft({ startDay: l.startDay, endDay: l.endDay, hashtag: tag }).ok) {
    return `The campaign’s marker “${tag}” isn’t one hashtag. Change it to letters, numbers and underscores, or clear it, then save.`;
  }
  return check.error;
}

function _editor(entry, releaseId) {
  const d = entry.draft || {};
  const check = validateWindowDraft(d);
  const days = check.ok ? `${check.value.days} day${check.value.days === 1 ? '' : 's'}` : '';
  const rid = escapeHtml(String(releaseId));
  return `
    <div class="rw-edit" role="group" aria-label="Release window days">
      <label class="rw-f"><span class="rw-f__l">First day</span>
        <input class="rw-in" type="date" value="${escapeHtml(d.startDay || '')}" data-action="rw-field" data-field="startDay" data-release-id="${rid}" /></label>
      <label class="rw-f"><span class="rw-f__l">Last day</span>
        <input class="rw-in" type="date" value="${escapeHtml(d.endDay || '')}" data-action="rw-field" data-field="endDay" data-release-id="${rid}" /></label>
      <label class="rw-f rw-f--tag"><span class="rw-f__l">Hashtag <span class="rw-opt">(optional)</span></span>
        <input class="rw-in" type="text" value="${escapeHtml(d.hashtag || '')}" placeholder="#tag" autocomplete="off" spellcheck="false"
               data-action="rw-field" data-field="hashtag" data-release-id="${rid}" /></label>
      <p class="rw-edit__n" aria-live="polite">${escapeHtml(days)}</p>
      ${entry.error ? `<p class="rw-err" role="alert">${escapeHtml(entry.error)}</p>` : ''}
      <div class="rw-edit__b">
        <button type="button" class="btn ghost" data-action="rw-cancel" data-release-id="${rid}">Cancel</button>
        <button type="button" class="btn primary" data-action="rw-save" data-release-id="${rid}" ${entry.busy ? 'disabled' : ''}>${entry.busy ? 'Saving…' : 'Save window'}</button>
      </div>
    </div>`;
}

/**
 * renderReleaseWindow(entry, { releaseId, now }) → HTML. Pure.
 * `entry` = { status: 'loading'|'ready'|'unavailable'|'error', vm, editing, draft, busy, error }.
 */
export function renderReleaseWindow(entry, { releaseId, now = null, reader = false } = {}) {
  const e = entry || { status: 'loading' };
  // An error from an action taken while the editor is closed (Convert, Clear)
  // is said here, never swallowed.
  const errLine = !e.editing && e.error ? `<p class="rw-err" role="alert">${escapeHtml(e.error)}</p>` : '';
  const editing = !!e.editing && !reader;
  const rid = escapeHtml(String(releaseId || ''));
  const o = now ? { now } : {};
  const head = (right = '') => `<div class="rw-head"><h3 class="rw-t">Release window</h3>${right}</div>`;
  if (e.status === 'loading' && !e.vm) {
    return `<section class="rw" aria-busy="true" aria-label="Release window">${head()}<p class="rw-line rw-dim">Reading the release window…</p></section>`;
  }
  if (e.status === 'error' || !e.vm) {
    return `<section class="rw" aria-label="Release window">${head()}<p class="rw-line">Couldn’t read the release window. <button type="button" class="rw-link" data-action="rw-retry" data-release-id="${rid}">Retry</button></p></section>`;
  }
  const vm = e.vm;
  if (e.status === 'unavailable') {
    return `<section class="rw" aria-label="Release window">${head()}<p class="rw-line rw-dim">Release windows can’t be saved on this database yet. Restart the app to finish its update.</p></section>`;
  }
  const w = vm.window;
  const chip = whereThisLives('release-window', { short: true });
  if (w) {
    const words = windowWords(w, o);
    const tag = w.hashtag ? ` · <span class="rw-tag">${escapeHtml(w.hashtag)}</span>` : '';
    const gone = !w.releaseFound
      ? `<p class="rw-line rw-warn">The release this window was for is no longer in the catalog${w.titleWhenSet ? ` (“${escapeHtml(w.titleWhenSet)}”)` : ''}.</p>` : '';
    const recap = w.state === 'ended'
      ? `<button type="button" class="btn rw-recap" data-action="rw-recap" data-release-id="${rid}">Launch recap</button>` : '';
    const actions = editing ? '' : `<div class="rw-actions">${recap}${reader ? '' : `
        <button type="button" class="rw-link" data-action="rw-edit" data-release-id="${rid}">Change…</button>
        <button type="button" class="rw-link" data-action="rw-clear" data-release-id="${rid}">Clear window</button>`}</div>`;
    return `
      <section class="rw" data-state="${escapeHtml(w.state || '')}" aria-label="Release window">
        ${head(chip)}
        <p class="rw-line"><span class="rw-status" data-state="${escapeHtml(w.state || '')}">${escapeHtml(words.status)}</span> · <span class="n">${escapeHtml(words.span)}</span>${tag}</p>
        <p class="rw-sub">${escapeHtml(words.ends || '')}${w.source === 'converted-campaign' ? ' Converted from Campaign mode.' : ''}</p>
        ${gone}
        ${errLine}
        ${editing ? _editor(e, releaseId) : actions}
      </section>`;
  }
  if (vm.beforeTracking) {
    const since = vm.trackingBegan && vm.trackingBegan.day ? ` (the first reading on this Mac is ${fmtDay(vm.trackingBegan.day, o)})` : '';
    return `<section class="rw" aria-label="Release window">${head()}<p class="rw-line">No release window: came out before tracking began${escapeHtml(since)}.</p></section>`;
  }
  const suggestion = vm.suggestion
    ? `<p class="rw-sub">Suggested: first ${escapeHtml(String(vm.suggestion.days))} days (${escapeHtml(fmtSpan(vm.suggestion.startDay, vm.suggestion.endDay, o))}). Nothing is saved until you set it.</p>`
    : (vm.release && !vm.release.releaseDay ? '<p class="rw-sub">The release date isn’t recorded, so there’s no suggestion.</p>' : '');
  const legacy = vm.legacy
    ? `<div class="rw-legacy"><p class="rw-line">Campaign mode ran for this release: <span class="n">${escapeHtml(fmtSpan(vm.legacy.startDay, vm.legacy.endDay, o))}</span>${vm.legacy.hashtag ? ` · ${escapeHtml(vm.legacy.hashtag)}` : ''}.</p>
        ${editing || reader ? '' : `<button type="button" class="btn" data-action="rw-convert" data-release-id="${rid}">Convert to release window</button>`}</div>`
    : '';
  return `
    <section class="rw" data-state="none" aria-label="Release window">
      ${head(chip)}
      <p class="rw-line">No release window.</p>
      ${suggestion}
      ${legacy}
      ${errLine}
      ${editing ? _editor(e, releaseId) : (reader ? '' : `<button type="button" class="btn rw-set" data-action="rw-edit" data-release-id="${rid}">Set release window…</button>`)}
    </section>`;
}

// ── actions ────────────────────────────────────────────────────────────────

function _entry(ctx, target, opts) {
  // Readers see no create or repair door, and the verbs refuse as well. A
  // read-only verb (the Launch recap only opens a view) passes {read:true}.
  if (_isReader(ctx) && !(opts && opts.read)) return null;
  const accountId = ctx && ctx.activeArtistId;
  const releaseId = target && target.dataset ? target.dataset.releaseId : null;
  if (!accountId || !releaseId) return null;
  const k = _key(accountId, releaseId);
  const entry = _cache.get(k);
  return entry ? { accountId, releaseId, k, entry } : null;
}

function _paint(ctx) { if (ctx && typeof ctx._render === 'function') ctx._render(); }

async function _persist(ctx, hit, draft, source) {
  const check = validateWindowDraft(draft);
  if (!check.ok) { hit.entry.error = check.error; _paint(ctx); return false; }
  hit.entry.busy = true; hit.entry.error = null; _paint(ctx);
  const res = await saveReleaseWindow(hit.accountId, { releaseRef: hit.releaseId, ...check.value, source });
  hit.entry.busy = false;
  if (!res.ok) { hit.entry.error = res.error; _paint(ctx); return false; }
  hit.entry.editing = false;
  hit.entry.draft = null;
  await _load(ctx, hit.accountId, hit.releaseId);
  return true;
}

export const releaseWindowActions = {
  'rw-retry': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const accountId = ctx && ctx.activeArtistId;
    const releaseId = target && target.dataset ? target.dataset.releaseId : null;
    if (!accountId || !releaseId) return;
    await _load(ctx, accountId, releaseId);
  },
  'rw-edit': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const hit = _entry(ctx, target);
    if (!hit || !hit.entry.vm) return;
    if (!hit.entry.vm.window && hit.entry.vm.beforeTracking) return; // no door before tracking
    hit.entry.editing = !hit.entry.editing;
    hit.entry.draft = hit.entry.editing ? _draftFrom(hit.entry.vm) : null;
    hit.entry.error = null;
    _paint(ctx);
  },
  'rw-cancel': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const hit = _entry(ctx, target);
    if (!hit) return;
    hit.entry.editing = false; hit.entry.draft = null; hit.entry.error = null;
    _paint(ctx);
  },
  // Typing never repaints (focus stays); a date change repaints the day count.
  'rw-field': (target, ctx, eventType) => {
    const hit = _entry(ctx, target);
    if (!hit || !hit.entry.editing) return;
    const f = target.dataset.field;
    if (!['startDay', 'endDay', 'hashtag'].includes(f)) return;
    if (!hit.entry.draft) hit.entry.draft = {};
    hit.entry.draft[f] = target.value || '';
    if (f !== 'hashtag' && eventType === 'change') _paint(ctx);
  },
  'rw-save': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const hit = _entry(ctx, target);
    if (!hit || !hit.entry.editing || hit.entry.busy) return;
    const d = hit.entry.draft || {};
    const ok = await _persist(ctx, hit, d, d.source === 'converted-campaign' ? 'converted-campaign' : 'owner');
    if (ok) showToast('success', 'Release window saved. It ends on its own.');
  },
  'rw-convert': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const hit = _entry(ctx, target);
    if (!hit || !hit.entry.vm || !hit.entry.vm.legacy || hit.entry.busy) return;
    const l = hit.entry.vm.legacy;
    const draft = _legacyDraft(l);
    const check = validateWindowDraft(draft);
    if (!check.ok) {
      // Fix round 2026-09-25 w1e: never fail quietly. Open the editor with the
      // campaign's own values and say what to change; Save is still the write.
      hit.entry.editing = true;
      hit.entry.draft = draft;
      hit.entry.error = _legacyProblem(l, check);
      _paint(ctx);
      return;
    }
    const ok = await _persist(ctx, hit, draft, 'converted-campaign');
    if (ok) showToast('success', 'Converted to a release window. Campaign mode is left as it was.');
  },
  'rw-clear': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const hit = _entry(ctx, target);
    if (!hit || !hit.entry.vm || !hit.entry.vm.window) return;
    const { confirmModal } = await import('../core/toast.js');
    const ok = await confirmModal({
      title: 'Clear this release window?',
      message: 'The release keeps its readings; only the window you set is cleared.',
      confirmLabel: 'Clear window',
      cancelLabel: 'Cancel',
    });
    if (!ok) return;
    const res = await clearReleaseWindowFor(hit.accountId, hit.releaseId);
    if (!res.ok) { showToast('error', res.error); return; }
    await _load(ctx, hit.accountId, hit.releaseId);
  },
  // After the window ends: the Reports "Release recap" preset.
  'rw-recap': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const hit = _entry(ctx, target, { read: true });
    const w = hit && hit.entry.vm ? hit.entry.vm.window : null;
    if (!hit || !w) return;
    try {
      const derive = await import('../screens/explore/report/derive.js');
      const picks = derive.applyPreset(RECAP_PRESET_ID);
      ctx.exploreRpt = { ...derive.ensureReportState(ctx.exploreRpt), preset: RECAP_PRESET_ID, picks: picks || [], savedId: null };
      ctx.exploreSeg = 'report';
      const { navigateTo } = await import('../router/index.js');
      await navigateTo(ctx, 'explore', {
        rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : undefined),
      });
      showToast('info', `Release recap opened. The window ran ${fmtSpan(w.startDay, w.endDay)}; set the report period to match it.`);
    } catch (_) {
      showToast('error', 'Couldn’t open the Release recap.');
    }
  },
};

registerActions(releaseWindowActions);
