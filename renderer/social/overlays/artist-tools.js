// artist-tools.js — 1.6 B5 Tools in the artist window: merge a duplicate
// artist into another one, move one platform account to another artist, and
// their Undo (toast + the History list on the Accounts tab).
//
// Pure helpers + the IPC calls (window.api.v2.tools.*). The preview counts
// come from the SAME backend planner that executes, and the executor refuses
// when the data changed since the preview (planKey).
//
// Writer Mac only: every action here is in OWNER_DATA_WRITE_ACTIONS
// (state/collect-role.js); the render passes drawer.canWriteOwner.

import { escapeHtml } from '../lib.js';
import { fmtCount, fmtDay } from '../lib/passport-format.js';
import { glassScan } from '../components/glass.js';
import { pushLayer, popLayer, LAYER_RANK } from '../core/focus-layers.js';

const TOKEN_RE = /^[a-f0-9]{8,64}$/;

function _api() {
  const t = typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.tools;
  return t && typeof t.previewMerge === 'function' ? t : null;
}

function _fail(res, fallback) {
  const out = { ok: false, error: (res && res.error) || fallback, code: (res && res.code) || null };
  // Review 8 F2: a team refusal says "Not shared — nothing changed".
  if (res && res.share === 'not_shared') out.share = 'not_shared';
  if (res && res.nothingChanged === true) out.nothingChanged = true;
  if (res && res.busy === true) out.busy = true;
  // A "different readings for the same day" refusal carries the keep-target
  // offer; hand it through so the sheet can show the choice.
  if (res && res.canKeepTarget === true) {
    out.canKeepTarget = true;
    out.keepTargetLabel = typeof res.keepTargetLabel === 'string' ? res.keepTargetLabel : null;
    out.leaveBothLabel = typeof res.leaveBothLabel === 'string' ? res.leaveBothLabel : null;
    out.conflicts = Array.isArray(res.conflicts) ? res.conflicts : [];
    // Corrections both artists hold that the keep choice also sets aside.
    out.keepTargetCorrections = Array.isArray(res.keepTargetCorrections) ? res.keepTargetCorrections.filter((c) => c && typeof c === 'object') : [];
  }
  return out;
}

// fix16 mop-up (merge-move-r1-5): a refusal for different readings on the
// same days can offer "Keep <B>'s readings for those days". The offer travels
// as canKeepTarget + keepTargetLabel (the label the refusal sentence quotes),
// and the choice goes back as keepTarget: true on the preview and the merge.
// The labels the backend refusal quotes travel with it (keepTargetLabel /
// leaveBothLabel); these are only the fallbacks for an answer without them.
const LEAVE_BOTH = 'Leave both as they are';
export function keepTargetOffer(res) {
  if (!res || res.ok || res.canKeepTarget !== true) return null;
  const label = typeof res.keepTargetLabel === 'string' && res.keepTargetLabel.trim() ? res.keepTargetLabel.trim() : null;
  const leave = typeof res.leaveBothLabel === 'string' && res.leaveBothLabel.trim() ? res.leaveBothLabel.trim() : LEAVE_BOTH;
  return label ? { label, leave } : null;
}

/**
 * previewMerge(fromId, toId, { keepTarget }?) — read-only. The result is
 * stamped with the choice it was computed for (`keepTarget`), and the apply
 * (applyMergePreview) reads that stamp, so a planKey can only ever be sent
 * back with the choice that produced it.
 */
export async function previewMerge(fromId, toId, opts) {
  const t = _api();
  if (!t) return { ok: false, error: 'Not available in this build' };
  const keepTarget = !!(opts && opts.keepTarget === true);
  const res = await t.previewMerge(keepTarget ? { fromId, toId, keepTarget: true } : { fromId, toId });
  if (res && res.ok) return { ...res, keepTarget };
  const out = _fail(res, 'Couldn’t count what would move.');
  const offer = keepTargetOffer(res);
  return offer ? { ...out, canKeepTarget: true, keepTargetLabel: offer.label, leaveBothLabel: offer.leave } : out;
}
export async function runMerge(fromId, toId, planKey, opts) {
  const keepTarget = !!(opts && opts.keepTarget === true);
  const res = await _api().mergeArtists(keepTarget ? { fromId, toId, planKey, keepTarget: true } : { fromId, toId, planKey });
  return res && res.ok ? res : _fail(res, 'Couldn’t merge these artists. Nothing changed.');
}
/** Apply exactly the preview the owner saw: its planKey with its own keepTarget choice. */
export async function applyMergePreview(pv) {
  if (!pv || !pv.ok || !pv.planKey || !pv.from || !pv.to) return { ok: false, error: 'Preview the merge first. Nothing changed.' };
  return runMerge(pv.from.id, pv.to.id, pv.planKey, { keepTarget: pv.keepTarget === true });
}
export async function previewMove(fromId, toId, platformKey) {
  const t = _api();
  if (!t) return { ok: false, error: 'Not available in this build' };
  const res = await t.previewMoveAccount({ fromId, toId, platformKey });
  return res && res.ok ? res : _fail(res, 'Couldn’t count what would move.');
}
export async function runMove(fromId, toId, platformKey, planKey) {
  const res = await _api().moveAccount({ fromId, toId, platformKey, planKey });
  return res && res.ok ? res : _fail(res, 'Couldn’t move that account. Nothing changed.');
}
export async function undoTool(undoToken) {
  if (!TOKEN_RE.test(String(undoToken || ''))) return { ok: false, error: 'Nothing to undo' };
  const res = await _api().undoArtistTool({ undoToken });
  return res && res.ok ? res : _fail(res, 'Couldn’t undo that change.');
}
export async function loadToolHistory(accountId) {
  const t = _api();
  if (!t || typeof t.artistToolHistory !== 'function') return [];
  try {
    const res = await t.artistToolHistory({ accountId });
    return res && res.ok && Array.isArray(res.rows) ? res.rows : [];
  } catch (_) { return []; }
}

function _n(n, one, many) { return `${fmtCount(n)} ${n === 1 ? one : many}`; }

/** "1,189 posts, 2,308 daily readings, 14 releases, 37 pitches" (only non-zero parts). */
export function describeMoveCounts(summary) {
  const s = summary || {};
  const parts = [];
  if (s.posts) parts.push(_n(s.posts, 'post', 'posts'));
  if (s.dailyReadings) parts.push(_n(s.dailyReadings, 'daily reading', 'daily readings'));
  if (s.postReadings) parts.push(_n(s.postReadings, 'post reading', 'post readings'));
  if (s.comments) parts.push(_n(s.comments, 'comment', 'comments'));
  if (s.releases) parts.push(_n(s.releases, 'release', 'releases'));
  if (s.pitches) parts.push(_n(s.pitches, 'pitch', 'pitches'));
  const other = (s.totalRows || 0) - (s.posts || 0) - (s.dailyReadings || 0) - (s.postReadings || 0)
    - (s.comments || 0) - (s.releases || 0) - (s.pitches || 0);
  if (other > 0) parts.push(_n(other, 'other saved row', 'other saved rows'));
  return parts.length ? parts.join(', ') : 'no saved history';
}

/** The preview sheet's message (plain text — confirmModal escapes it). */
export function mergePreviewMessage(pv, { keepTarget = false } = {}) {
  const s = pv.summary || {};
  const lines = [`Moves ${describeMoveCounts(s)} from ${pv.from.name} into ${pv.to.name}.`];
  // fix16 mop-up C8: after "Keep <B>'s readings", the confirm says what that
  // choice sets aside, before anything moves.
  if (keepTarget) lines.push(`Where both have a reading for the same day, ${pv.to.name}’s is kept and ${pv.from.name}’s is set aside (Undo brings it back).`);
  if (s.platforms) lines.push(`${_n(s.platforms, 'account joins', 'accounts join')} ${pv.to.name}; ${pv.from.name} leaves the roster.`);
  if (s.duplicatesDropped > 0) lines.push(`${_n(s.duplicatesDropped, 'row was', 'rows were')} saved under both and identical — kept once (Undo brings them back).`);
  lines.push('A backup is taken first. You can Undo from the toast or the artist’s History.');
  return lines.join(' ');
}

export function movePreviewMessage(pv, label) {
  const s = pv.summary || {};
  const lines = [`Moves ${label} and its ${describeMoveCounts(s)} from ${pv.from.name} to ${pv.to.name}.`];
  if (pv.newPlatformKey && pv.newPlatformKey !== pv.platformKey) lines.push(`${pv.to.name} already has one there, so it becomes their next account of that kind.`);
  if (s.releaseLinksRemoved) lines.push(`${_n(s.releaseLinksRemoved, 'link', 'links')} to ${pv.from.name}’s releases can’t follow and ${s.releaseLinksRemoved === 1 ? 'is' : 'are'} removed (Undo restores them).`);
  lines.push('Releases and pitches stay with the artist. A backup is taken first; you can Undo.');
  return lines.join(' ');
}

/**
 * What the two artists disagree on, from the refusal's conflicts. `days` counts
 * distinct calendar dates (a day two platforms both differ on is still one
 * day); a conflict with no date is never called a day, it only adds to
 * `readings`. `platforms` is the per-platform breakdown for the strip.
 */
export function overlapSummary(conflicts) {
  const days = new Set();
  const plat = new Map();
  let readings = 0;
  let undated = 0;
  for (const c of Array.isArray(conflicts) ? conflicts : []) {
    if (!c) continue;
    readings += 1;
    const key = c.platformKey || (c.table ? String(c.table).replace(/_/g, ' ') : 'other');
    if (!plat.has(key)) plat.set(key, new Set());
    if (c.date) { days.add(c.date); plat.get(key).add(c.date); } else undated += 1;
  }
  const sorted = [...days].sort();
  return {
    days: days.size, readings, undated,
    first: sorted[0] || null, last: sorted[sorted.length - 1] || null,
    platforms: [...plat].map(([key, set]) => ({ key, days: set.size })),
  };
}

/** Distinct overlapping calendar days (see overlapSummary). */
export function overlapDayCount(conflicts) { return overlapSummary(conflicts).days; }

/**
 * Everything the keep-target sheet shows, as escaped HTML strings plus the two
 * flags that drive its buttons. Pure: the sheet controller patches the DOM from
 * this, so a choice never rebuilds (and never blurs) the focused option.
 *   m: { fromName, toName, overlap, keepLabel?, leaveLabel?, corrections?, choice: 'from'|'target', loading, preview, error }
 * `corrections` ([{ platformKey, metric, day }]) are the source's corrections
 * the keep choice also sets aside; they are named apart from the readings.
 */
function _correctionText(c) {
  const what = [c.platformKey || 'all platforms', c.metric ? String(c.metric).replace(/_/g, ' ') : null].filter(Boolean).join(' ');
  return c.day ? `${what} on ${fmtDay(c.day)}` : what;
}
const _list = (xs) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const _label = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
export function mergeChoiceView(m) {
  const fromRaw = m.fromName || 'this artist';
  const toRaw = m.toName || 'the other artist';
  const from = escapeHtml(fromRaw);
  const to = escapeHtml(toRaw);
  const ov = m.overlap || overlapSummary([]);
  const target = m.choice === 'target';
  const n = ov.days > 0 ? ov.days : ov.readings;
  const unit = ov.days > 0 ? (ov.days === 1 ? 'day overlaps' : 'days overlap') : (ov.readings === 1 ? 'reading differs' : 'readings differ');
  const range = ov.first && ov.last ? (ov.first === ov.last ? fmtDay(ov.first) : `${fmtDay(ov.first)} to ${fmtDay(ov.last)}`) : '';
  const pv = target && m.preview && m.preview.ok ? m.preview : null;
  const corr = Array.isArray(m.corrections) ? m.corrections.filter((c) => c && typeof c === 'object') : [];
  const lines = [];
  if (m.merging) lines.push('Merging…');
  else if (target && m.loading && !pv) lines.push('Counting…');
  else if (target && m.error) lines.push(m.error);
  else if (pv) {
    if (m.loading) lines.push('Updating…');
    else if (m.notice) lines.push(m.notice);
    const s = pv.summary || {};
    // The backend's own folding counts, by why each row drops (account joins,
    // folded posts and removed release links are not readings).
    const k = (f) => Math.max(0, Number(s[f]) || 0);
    const aside = k('readingsSetAside');
    const asideCorr = k('correctionsSetAside');
    const moved = describeMoveCounts(s);
    lines.push(moved === 'no saved history' ? `Nothing else moves into ${toRaw}.` : `Moves ${moved} into ${toRaw}.`);
    if (aside > 0) lines.push(`${_n(aside, 'reading', 'readings')} of ${fromRaw}’s ${aside === 1 ? 'is' : 'are'} set aside; ${toRaw}’s stay.`);
    if (asideCorr > 0) lines.push(`${_n(asideCorr, 'correction', 'corrections')} of ${fromRaw}’s ${asideCorr === 1 ? 'is' : 'are'} set aside; ${toRaw}’s stay.`);
    for (const [f, one, many] of [['identicalReadings', 'identical reading is', 'identical readings are'],
      ['identicalComments', 'identical comment is', 'identical comments are'], ['identicalCorrections', 'identical correction is', 'identical corrections are']]) {
      if (k(f) > 0) lines.push(`${_n(k(f), one, many)} kept once.`);
    }
    lines.push(s.platforms ? `${_n(s.platforms, 'account joins', 'accounts join')} ${toRaw}; ${fromRaw} leaves the roster.` : `${fromRaw} leaves the roster.`);
    lines.push('A backup is taken first. Undo brings everything back.');
  }
  const err = target && !m.loading && !!m.error;
  return {
    title: `Merge ${from} into ${to}?`,
    busy: !!m.merging,
    figure: `<span class="ah-keep__n">${escapeHtml(fmtCount(n))}</span> ${unit}`,
    range: escapeHtml(range),
    strip: ov.platforms.map((p) => `<span class="ah-keep__chip">${escapeHtml(p.key)}${p.days ? ` · ${escapeHtml(_n(p.days, 'day', 'days'))}` : ''}</span>`).join(''),
    // The two choices carry the labels the refusal sentence quotes.
    fromTitle: escapeHtml(_label(m.leaveLabel) || LEAVE_BOTH),
    fromSub: 'Nothing merges while the numbers differ.',
    targetTitle: escapeHtml(_label(m.keepLabel) || `Keep ${toRaw}’s readings for those days`),
    targetSub: corr.length
      ? `${from}’s readings for those days and ${corr.length === 1 ? 'its correction for' : 'its corrections for'} ${escapeHtml(_list(corr.map(_correctionText)))} are set aside. Undo brings them back.`
      : `${from}’s readings for those days are set aside. Undo brings them back.`,
    result: lines.map((l) => `<span class="ah-keep__ln">${escapeHtml(l)}</span>`).join(''),
    resultErr: err,
    canApply: !!pv && !m.loading && !m.merging,
  };
}

let _sheetOpen = false;

// Reader Macs hide the apply button (20-freshness-strip.css keys off this).
function readerMode() {
  try {
    const root = document.documentElement;
    return !!(root && typeof root.getAttribute === 'function' && root.getAttribute('data-owner-data') === 'read');
  } catch (_) { return false; }
}

function _confirmRoot() {
  let root = document.getElementById('sa-confirm-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'sa-confirm-root';
    document.body.appendChild(root);
  }
  return root;
}

/**
 * Open the keep-target sheet. Resolves the keep-target preview the owner was
 * looking at when they pressed Merge (feed it to applyMergePreview), or null
 * when they cancel. The keep-target preview is fetched as soon as the sheet
 * opens (read-only), so choosing it shows counts at once; choosing it with
 * nothing usable on hand re-runs the preview, and a slower earlier answer can
 * never replace a newer one. Mounts in #sa-confirm-root like confirmModal, so
 * the global Escape ladder and shortcuts treat it as the live modal.
 *
 * With `apply(pv)` the sheet stays open through the write: it shows "Merging…",
 * closes on success, and on a stale-preview refusal re-counts in place and asks
 * the owner to check the new numbers. It then resolves { applied, pv }.
 */
const PREVIEW_FRESH_MS = 5000;

export function openMergeChoiceSheet({ fromId, toId, fromName, toName, refusal, apply: applyFn }) {
  if (_sheetOpen || typeof document === 'undefined' || !document.body
    || typeof document.createElement !== 'function' || typeof document.getElementById !== 'function') return Promise.resolve(null);
  const model = {
    fromName, toName, overlap: overlapSummary(refusal && refusal.conflicts),
    keepLabel: refusal && refusal.keepTargetLabel, leaveLabel: refusal && refusal.leaveBothLabel,
    corrections: refusal && Array.isArray(refusal.keepTargetCorrections) ? refusal.keepTargetCorrections : [],
    choice: 'from', loading: false, preview: null, error: null, notice: null, merging: false,
  };
  _sheetOpen = true;
  return new Promise((resolve) => {
    const prev = document.activeElement || null;
    const el = (tag, cls, attrs) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      for (const k of Object.keys(attrs || {})) n.setAttribute(k, attrs[k]);
      return n;
    };
    const backdrop = el('div', 'sa-confirm-backdrop');
    const dialog = el('div', 'sa-confirm-dialog lg lg--overlay ah-keep', {
      'data-glass': '', role: 'dialog', 'aria-modal': 'true',
      'aria-label': `Merge ${fromName || 'artist'} into ${toName || 'artist'}`,
      'aria-describedby': 'ah-keep-fig ah-keep-note',
    });
    const content = el('div', 'lg__content sa-confirm-dialog__content');
    const title = el('div', 'sa-confirm-title');
    const fig = el('div', 'ah-keep__fig', { id: 'ah-keep-fig' });
    const strip = el('div', 'ah-keep__strip');
    const note = el('p', 'sa-confirm-body', { id: 'ah-keep-note' });
    note.innerHTML = 'Both have readings for the same days, with different numbers.';
    const group = el('div', 'ah-keep__opts', { role: 'radiogroup', 'aria-label': 'Which readings to keep' });
    const mkOpt = (id) => {
      const b = el('button', 'ah-keep__opt', { type: 'button', role: 'radio', 'data-action': 'ah-keep-choose', 'data-choice': id });
      const t = el('span', 'ah-keep__t');
      const s = el('span', 'ah-keep__s');
      b.appendChild(t); b.appendChild(s);
      return { id, b, t, s };
    };
    const optFrom = mkOpt('from');
    const optTarget = mkOpt('target');
    group.appendChild(optFrom.b); group.appendChild(optTarget.b);
    const res = el('div', 'ah-keep__res', { role: 'status', 'aria-live': 'polite' });
    const footer = el('div', 'sa-confirm-footer');
    const cancel = el('button', 'sa-confirm-btn sa-confirm-cancel', { type: 'button', 'data-action': 'ah-keep-cancel' });
    cancel.innerHTML = 'Cancel';
    const apply = el('button', 'sa-confirm-btn sa-confirm-accept', { type: 'button', 'data-action': 'ah-keep-apply', 'data-owner-write': '' });
    apply.innerHTML = 'Merge artists';
    footer.appendChild(cancel); footer.appendChild(apply);
    for (const n of [title, fig, strip, note, group, res, footer]) content.appendChild(n);
    dialog.appendChild(content); backdrop.appendChild(dialog);

    let seq = 0;
    let done = false;
    let layerId = null;
    const focusNode = (n) => { if (n && typeof n.focus === 'function') { try { n.focus(); } catch (_) { /* ignore */ } } };
    const view0 = mergeChoiceView(model);
    title.innerHTML = view0.title;
    fig.innerHTML = view0.figure + (view0.range ? ` <span class="ah-keep__rng">${view0.range}</span>` : '');
    strip.innerHTML = view0.strip;
    optFrom.t.innerHTML = view0.fromTitle; optFrom.s.innerHTML = view0.fromSub;
    optTarget.t.innerHTML = view0.targetTitle; optTarget.s.innerHTML = view0.targetSub;
    // Patch only what changed: the focused option is never replaced.
    const patch = () => {
      const v = mergeChoiceView(model);
      for (const o of [optFrom, optTarget]) {
        const on = o.id === model.choice;
        o.b.className = `ah-keep__opt${on ? ' is-on' : ''}`;
        o.b.setAttribute('aria-checked', on ? 'true' : 'false');
        o.b.setAttribute('tabindex', on ? '0' : '-1');
        // Frozen while the write runs, so the screen always shows what is written.
        o.b.disabled = v.busy;
        o.b.setAttribute('aria-disabled', v.busy ? 'true' : 'false');
      }
      res.className = `ah-keep__res${v.resultErr ? ' ah-keep__res--err' : ''}`;
      res.innerHTML = v.result;
      apply.disabled = !v.canApply;
      cancel.disabled = v.busy;
      dialog.setAttribute('aria-busy', v.busy ? 'true' : 'false');
    };
    // The apply button is hidden in reader mode (html[data-owner-data=read]),
    // so Tab never lands on it there.
    const ring = () => [model.choice === 'target' ? optTarget.b : optFrom.b, cancel, ...(apply.disabled || readerMode() ? [] : [apply])];

    const close = (result) => {
      if (done) return;
      done = true;
      seq += 1;
      _sheetOpen = false;
      // Off the focus stack; focus goes back to what opened the sheet.
      popLayer(layerId);
      backdrop.classList.add('is-out');
      const removeNode = () => { if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop); };
      backdrop.addEventListener('transitionend', removeNode, { once: true });
      setTimeout(removeNode, 350);
      resolve(result);
    };
    // The sheet is a layer on the one focus stack (core/focus-layers.js; 1.9
    // Task 10). Tab steps through the stated ring (the checked option,
    // Cancel, Merge when it can run) and never reaches the artist window
    // behind: only the top layer answers Tab. Escape closes the sheet and is
    // consumed there, so one Escape never also closes the drawer behind; it
    // is refused while the write runs. The radio keys are the layer's own.
    function onKey(e) {
      if (!e || done) return;
      if (model.merging) return;
      const opts = [optFrom.b, optTarget.b];
      const onOpt = opts.includes(document.activeElement);
      if (onOpt && (e.key === 'Home' || e.key === 'End')) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const next = e.key === 'Home' ? 'from' : 'target';
        choose(next);
        focusNode(next === 'target' ? optTarget.b : optFrom.b);
        return true;
      }
      const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (dir && onOpt) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const next = model.choice === 'from' ? 'target' : 'from';
        choose(next);
        focusNode(next === 'target' ? optTarget.b : optFrom.b);
        return true;
      }
      return false;
    }
    const load = async () => {
      const mine = ++seq;
      model.loading = true; model.error = null; patch();
      let pv;
      try { pv = await previewMerge(fromId, toId, { keepTarget: true }); } catch (_) { pv = { ok: false, error: 'Couldn’t count what would move.' }; }
      if (done || mine !== seq) return; // the owner has moved on
      model.loading = false;
      if (pv.ok) { model.preview = { ...pv, at: Date.now() }; model.error = null; } else { model.preview = null; model.error = pv.error; }
      patch();
    };
    function choose(choice) {
      if (model.merging || choice === model.choice) return;
      model.choice = choice;
      model.notice = null; // the owner has moved on from the refusal
      // Re-run when nothing usable is on hand or the counts have aged.
      const pv = model.preview;
      if (choice === 'target' && !(pv && pv.ok && Date.now() - (pv.at || 0) < PREVIEW_FRESH_MS)) { load(); return; }
      patch();
    }
    backdrop.addEventListener('click', (e) => {
      if (model.merging) return; // inert while the write runs: no cancel, no choice
      if (e.target === backdrop) { close(null); return; }
      const t = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
      if (!t || t.disabled) return;
      const a = t.getAttribute('data-action');
      if (a === 'ah-keep-cancel') close(null);
      else if (a === 'ah-keep-choose') choose(t.getAttribute('data-choice') === 'target' ? 'target' : 'from');
      else if (a === 'ah-keep-apply') {
        // Only the preview on screen, for the choice on screen.
        if (!(model.choice === 'target' && model.preview && model.preview.ok && !model.loading && !model.merging)) return;
        const seen = model.preview;
        if (typeof applyFn !== 'function') { close(seen); return; }
        run(seen);
      }
    });
    async function run(seen) {
      model.merging = true; model.notice = null; patch();
      let res;
      try { res = await applyFn(seen); } catch (_) { res = { ok: false, error: 'Couldn’t merge these artists. Nothing changed.' }; }
      if (done) return;
      model.merging = false;
      if (res && !res.ok && res.code === 'stale-preview') {
        model.notice = 'The numbers changed. Check them again.';
        load();
        return;
      }
      close({ applied: res, pv: seen });
    }
    // The keep sheet mounts in the confirm slot and takes the confirm's rank
    // (ruling R72).
    layerId = pushLayer({
      root: () => backdrop,
      opener: prev,
      rank: LAYER_RANK.confirm,
      onClose: () => { if (model.merging) return false; close(null); return undefined; },
      ring: () => ring().filter((n) => !n.disabled),
      cycle: 'every',
      onKeydown: onKey,
    });
    patch();
    _confirmRoot().appendChild(backdrop);
    try { glassScan(); } catch (_) { /* the sheet stays readable without glass */ }
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    raf(() => { if (!done) backdrop.classList.add('is-in'); });
    raf(() => { if (!done) focusNode(optFrom.b); });
    // Warm the keep-target preview while the owner reads the sheet.
    load().then(() => {}, () => {});
  });
}

function _histLine(r) {
  const when = r.at ? fmtDay(String(r.at).slice(0, 10)) : '';
  const what = r.kind === 'merge'
    ? `Merged ${escapeHtml(r.fromName || 'an artist')} into ${escapeHtml(r.toName || 'this artist')}`
    : `Moved ${escapeHtml(r.platformKey || 'an account')} from ${escapeHtml(r.fromName || '')} to ${escapeHtml(r.toName || '')}`;
  const n = r.summary ? ` · ${escapeHtml(describeMoveCounts(r.summary))}` : '';
  // Not undoable now (a newer change on top, or an artist removed): a dimmed
  // note with the plain reason instead of a button that would refuse.
  const blocked = !r.undone && r.undoable === false;
  const note = r.blockedReason === 'newer' ? 'Undo the newer change first' : 'Can’t be undone here';
  const undo = r.undone
    ? '<span class="ah-dim">Undone</span>'
    : blocked
      ? `<span class="ah-dim" title="${escapeHtml(r.blockedMessage || note)}">${escapeHtml(note)}</span>`
      : `<button type="button" class="ah-link" data-action="ah-tool-undo" data-token="${escapeHtml(r.undoToken)}">Undo</button>`;
  return `<li class="ah-tools__h">${what}${n}${when ? ` · ${escapeHtml(when)}` : ''} ${undo}</li>`;
}

/**
 * The Accounts tab's tools strip: "Merge into…" (one button per other artist)
 * and the History of merges/moves with Undo. '' on a reader Mac.
 */
export function renderToolsStrip(drawer, name) {
  if (!drawer || drawer.mode !== 'edit' || drawer.canWriteOwner === false) return '';
  const others = Array.isArray(drawer.toolArtists) ? drawer.toolArtists : [];
  const hist = Array.isArray(drawer.toolHistory) ? drawer.toolHistory : [];
  const merge = others.length ? `
      <p class="ah-tools__l">Duplicate artist? Merge ${escapeHtml(name)} into:
        ${others.map((a) => `<button type="button" class="ah-link" data-action="ah-merge-artist" data-to-id="${escapeHtml(a.id)}">${escapeHtml(a.name || 'Unnamed')}</button>`).join(' · ')}
      </p>` : '';
  const history = hist.length ? `
      <p class="ah-tools__l">History</p>
      <ul class="ah-tools__list">${hist.map(_histLine).join('')}</ul>` : '';
  if (!merge && !history) return '';
  return `<div class="ah-tools" data-owner-write>${merge}${history}</div>`;
}

/** Row-menu items "Move to <artist>" for one platform account. '' on a reader Mac. */
export function moveMenuItems(drawer, platformKey) {
  if (!drawer || drawer.canWriteOwner === false) return '';
  const others = Array.isArray(drawer.toolArtists) ? drawer.toolArtists : [];
  if (!others.length || !platformKey) return '';
  return `<div class="ah-menu__sep" role="separator"></div>${others.map((a) => `<button type="button" role="menuitem" class="ah-menu__i" data-action="ah-move-artist"
      data-platform="${escapeHtml(platformKey)}" data-to-id="${escapeHtml(a.id)}">Move to ${escapeHtml(a.name || 'another artist')}…</button>`).join('')}`;
}
