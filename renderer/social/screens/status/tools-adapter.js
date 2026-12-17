// screens/status/tools-adapter.js — the two Status housekeeping tools (1.6 B5,
// 2026-10-01): "Storage · 2.4 GB" (breakdown + cleanup to the Trash) and
// "Diagnostics · Export…" (preview, then save a redacted zip).
//
// The ONLY renderer caller of window.api.cleanup.* and window.api.diagnostics.*.
// Main sends codes and byte counts; every word on screen is decided here.
// Pure except the four bridge helpers at the bottom (they never throw).
//
// Per-Mac housekeeping: writers and readers see the same tools.

import { fmtRelative, JUST_NOW } from '../../lib/passport-format.js';

// ── units ───────────────────────────────────────────────────────────────────

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

/**
 * An honest size: "0 bytes", "512 bytes", "12 KB", "820 MB", "2.4 GB"; "—"
 * only when unknown. (The Status rows' sizeLabel floors at 1 MB, which would
 * call an empty folder "1 MB" here.)
 */
export function bytesLabel(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 bytes';
  if (bytes < KB) return `${Math.round(bytes)} ${Math.round(bytes) === 1 ? 'byte' : 'bytes'}`;
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / KB))} KB`;
  if (bytes < GB) return `${bytes >= 100 * MB ? Math.round(bytes / MB) : Math.round((bytes / MB) * 10) / 10} MB`;
  return `${bytes >= 100 * GB ? Math.round(bytes / GB) : Math.round((bytes / GB) * 10) / 10} GB`;
}

// ── storage ─────────────────────────────────────────────────────────────────

export const STORAGE_CATS = Object.freeze({
  database: { label: 'Database', tone: 1, tip: 'All your numbers. Never cleaned up.' },
  backups: { label: 'Backups', tone: 2, tip: 'Nightly copies beyond the newest 14 can go. The newest 14 and every safety copy made before an update or a restore always stay.' },
  covers: { label: 'Covers and thumbnails', tone: 3, tip: 'Only full-size originals of covers that already have a screen-size copy can go. The screen-size copy stays and is what the app shows and sends to the team, so nothing disappears. Covers of old posts may not be downloadable again.' },
  logs: { label: 'Logs', tone: 4, tip: 'Older and rotated log files. The one in use stays.' },
  debug: { label: 'Debug captures', tone: 5, tip: 'Pages saved when a capture failed, kept to diagnose it.' },
  editions: { label: 'Edition cache', tone: 6, tip: 'Scratch files from the last team publish. Rebuilt every time. Anything not yet sent always stays.' },
  other: { label: 'Other', tone: 0, tip: 'Login sessions, browser engines, your Files, settings and the rest. Never cleaned up here.' },
});
const ORDER = Object.keys(STORAGE_CATS);

/** "1,204 items" / "1 item". */
export function itemsLabel(n) {
  const v = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return `${v.toLocaleString('en-US')} ${v === 1 ? 'item' : 'items'}`;
}

function pct(part, total) {
  return total > 0 && Number.isFinite(part) ? Math.max(0, Math.min(100, (part / total) * 100)) : 0;
}

const STALE_MS = 10 * 60 * 1000;

/** "Measured 3 hours ago" once a measurement is older than ten minutes; '' before that or when unknown. */
export function measuredAgo(atIso, nowMs) {
  const at = Date.parse(atIso);
  if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return '';
  const ms = nowMs - at;
  if (ms < STALE_MS) return '';
  // release-18: the shared Intl ladder (lib/passport-format.js fmtRelative).
  return `Measured ${fmtRelative(new Date(at).toISOString(), { now: nowMs, maxDays: Infinity }) || JUST_NOW}`;
}

/** The Status row's figure: total + one stacked bar. scan null → "—". */
export function storageRowVM(scan, { loading = false, nowMs = null } = {}) {
  if (!scan || scan.ok !== true) {
    const busy = scan && scan.code === 'busy';
    return {
      known: false,
      total: '—',
      loading,
      reason: loading ? 'Measuring this Mac’s app data…'
        : busy ? 'A cleanup is running. The size comes back when it is done.'
          : 'Not measured yet. Measuring reads every folder of the app data, so it runs when you ask.',
      segs: [],
      freeable: '',
      when: '',
    };
  }
  const total = Number(scan.totalBytes) || 0;
  const cats = Array.isArray(scan.categories) ? scan.categories : [];
  const segs = ORDER.map((k) => cats.find((c) => c && c.key === k)).filter(Boolean)
    .map((c) => ({ key: c.key, tone: STORAGE_CATS[c.key].tone, label: STORAGE_CATS[c.key].label, pct: pct(c.bytes, total), size: bytesLabel(c.bytes) }));
  const freeBytes = cats.reduce((n, c) => n + (c && c.cleanable ? Number(c.cleanable.bytes) || 0 : 0), 0);
  const freeable = freeBytes > 0 ? `${bytesLabel(freeBytes)} can go` : 'Nothing to clean up';
  const age = measuredAgo(scan.at, nowMs);
  return {
    known: true,
    // A walk that hit its entry budget under-counts: say so with ≈.
    total: `${scan.truncated === true ? '≈ ' : ''}${bytesLabel(total)}`,
    segs,
    freeable,
    age,
    when: age ? `${freeable} · ${age}` : freeable,
    truncated: scan.truncated === true,
  };
}

/**
 * The Storage sheet.
 *   scan      — cleanup:scan result
 *   sheet     — { selected: string[], open: string|null, confirm, running, result, error }
 */
export function storageSheetVM(scan, sheet = {}) {
  const row = storageRowVM(scan, { loading: sheet.loading === true });
  if (!row.known) return { known: false, loading: sheet.loading === true, error: sheet.error || '', row };
  const total = Number(scan.totalBytes) || 0;
  const selected = new Set(Array.isArray(sheet.selected) ? sheet.selected : []);
  const cats = ORDER.map((k) => scan.categories.find((c) => c && c.key === k)).filter(Boolean).map((c) => {
    const meta = STORAGE_CATS[c.key];
    const cl = c.cleanable && Number(c.cleanable.count) > 0 ? c.cleanable : null;
    return {
      key: c.key,
      label: meta.label,
      tip: meta.tip,
      tone: meta.tone,
      size: bytesLabel(c.bytes),
      pct: pct(c.bytes, total),
      cleanable: cl ? {
        count: cl.count,
        size: bytesLabel(cl.bytes),
        line: `${itemsLabel(cl.count)} · ${bytesLabel(cl.bytes)}`,
        items: (Array.isArray(cl.items) ? cl.items : []).map((it) => ({ name: String(it.name || ''), size: bytesLabel(it.bytes) })),
        more: Number(cl.more) > 0 ? `and ${itemsLabel(cl.more)} more` : '',
      } : null,
      kept: !cl,
      selected: !!cl && selected.has(c.key),
      open: sheet.open === c.key,
    };
  });
  const chosen = cats.filter((c) => c.selected);
  const freeBytes = chosen.reduce((n, c) => {
    const raw = scan.categories.find((x) => x.key === c.key);
    return n + (raw && raw.cleanable ? Number(raw.cleanable.bytes) || 0 : 0);
  }, 0);
  const count = chosen.reduce((n, c) => n + c.cleanable.count, 0);
  return {
    known: true,
    total: row.total,
    segs: row.segs,
    cats,
    chosenKeys: chosen.map((c) => c.key),
    action: count > 0 ? `Move ${itemsLabel(count)} to the Trash` : 'Choose what to clean up',
    // Moving to the Trash frees nothing until the Trash is emptied: never "frees".
    frees: count > 0 ? `${bytesLabel(freeBytes)} to the Trash` : '',
    confirmLine: count > 0
      ? `Move ${itemsLabel(count)} (${bytesLabel(freeBytes)}) to the Trash? Empty the Trash to free the space; Put Back in Finder restores them.`
      : '',
    canRun: count > 0 && !sheet.running,
    confirm: sheet.confirm === true && count > 0,
    running: sheet.running === true,
    result: sheet.result ? cleanupResultLine(sheet.result) : '',
    resultTone: sheet.result ? cleanupResultTone(sheet.result) : '',
    error: sheet.error || '',
  };
}

/** The toast tone for a finished cleanup: nothing moved but something failed is a warning. */
export function cleanupResultTone(res) {
  const t = (res && res.trashed) || {};
  if (!res || res.ok !== true) return 'error';
  if (!(Number(t.count) > 0) && (Number(res.failed) > 0 || Number(res.skipped) > 0)) return 'warn';
  return Number(res.failed) > 0 ? 'warn' : 'success';
}

/** One line for a finished cleanup. */
export function cleanupResultLine(res) {
  if (!res || res.ok !== true) return '';
  const t = res.trashed || {};
  const parts = Number(t.count) > 0
    ? [`Moved ${itemsLabel(t.count)} (${bytesLabel(Number(t.bytes) || 0)}) to the Trash. Empty the Trash to free the space; Put Back in Finder restores them.`]
    : ['Nothing was moved.'];
  if (res.skipped > 0) parts.push(`${itemsLabel(res.skipped)} changed since the preview and stayed.`);
  if (res.failed > 0) parts.push(`${itemsLabel(res.failed)} could not be moved.`);
  return parts.join(' ');
}

const CLEANUP_ERRORS = Object.freeze({
  'stale-plan': 'That preview is out of date. Check the list again.',
  busy: 'A cleanup is already running.',
  invalid: 'That cleanup could not start.',
});

// ── diagnostics ─────────────────────────────────────────────────────────────

const DIAG_ICONS = Object.freeze({ app: 'monitor', schema: 'list-tree', tables: 'grid', log: 'file', sync: 'users', backups: 'shield', settings: 'settings' });

const DIAG_ERRORS = Object.freeze({
  'leak-blocked': 'Something secret-looking is still in it, so it can’t be saved.',
  'write-failed': 'The file could not be saved.',
  'collect-failed': 'The diagnostics could not be gathered.',
});

/** The preview sheet: what is inside, before saving. */
export function diagSheetVM(sheet = {}) {
  const p = sheet.preview;
  if (sheet.loading) return { loading: true };
  if (!p || p.ok !== true) return { loading: false, error: sheet.error || 'The diagnostics could not be gathered.' };
  const sections = (Array.isArray(p.sections) ? p.sections : []).map((s) => ({
    key: String(s.key || ''),
    iconName: DIAG_ICONS[s.key] || 'file',
    label: String(s.label || ''),
    count: s.count === null || s.count === undefined ? '—' : Number(s.count).toLocaleString('en-US'),
    detail: String(s.detail || ''),
    ok: s.ok === true,
  }));
  return {
    loading: false,
    fileName: String(p.fileName || 'sa-diag.zip'),
    size: bytesLabel(p.totalBytes),
    sections,
    clean: p.clean === true,
    saving: sheet.saving === true,
    saved: sheet.saved || null,
    // Why Save is off: the gate's rule names (never the matched text).
    blocked: p.clean === true ? '' : `${DIAG_ERRORS['leak-blocked']}${Array.isArray(p.leaks) && p.leaks.length ? ` Found: ${p.leaks.map(String).join(', ')}.` : ''}`,
    error: sheet.error || '',
    excerpt: Array.isArray(p.excerpt) ? p.excerpt.map((l) => String(l)) : [],
    excerptOpen: sheet.excerptOpen === true,
    removedKeys: Array.isArray(p.removedKeys) ? p.removedKeys.map((k) => String(k)) : [],
  };
}

// ── bridge helpers (never throw) ────────────────────────────────────────────

function _api() {
  return typeof window !== 'undefined' && window.api ? window.api : null;
}

/** `cached` reads the last answer only (never walks); `fresh` always walks. */
export async function scanStorage({ fresh = false, cached = false } = {}) {
  const api = _api();
  if (!api || !api.cleanup || typeof api.cleanup.scan !== 'function') return { ok: false, code: 'no-bridge' };
  try {
    const r = await api.cleanup.scan(cached === true ? { cached: true } : { fresh: fresh === true });
    return r && r.ok === true ? r : { ok: false, code: (r && r.code) || 'scan-failed' };
  } catch (_) {
    return { ok: false, code: 'scan-failed' };
  }
}

export async function runCleanup(planId, categories) {
  const api = _api();
  if (!api || !api.cleanup || typeof api.cleanup.run !== 'function') return { ok: false, message: 'Cleanup is not available.' };
  if (typeof planId !== 'string' || !Array.isArray(categories) || !categories.length) return { ok: false, message: CLEANUP_ERRORS.invalid };
  try {
    const r = await api.cleanup.run({ planId, categories: categories.filter((c) => typeof c === 'string') });
    if (r && r.ok === true) return { ok: true, result: r, message: cleanupResultLine(r), tone: cleanupResultTone(r) };
    return { ok: false, code: r && r.code, message: CLEANUP_ERRORS[r && r.code] || 'The cleanup did not finish.' };
  } catch (_) {
    return { ok: false, message: 'The cleanup did not finish.' };
  }
}

export async function previewDiagnostics() {
  const api = _api();
  if (!api || !api.diagnostics || typeof api.diagnostics.preview !== 'function') return { ok: false, code: 'no-bridge' };
  try {
    const r = await api.diagnostics.preview();
    return r && r.ok === true ? r : { ok: false, code: (r && r.code) || 'collect-failed' };
  } catch (_) {
    return { ok: false, code: 'collect-failed' };
  }
}

/** → { ok:true, message } | { ok:false, canceled:true } | { ok:false, message } */
export async function exportDiagnostics() {
  const api = _api();
  if (!api || !api.diagnostics || typeof api.diagnostics.export !== 'function') return { ok: false, message: 'Export is not available.' };
  try {
    const r = await api.diagnostics.export();
    if (r && r.ok === true) {
      const name = typeof r.path === 'string' ? r.path.split('/').pop() : 'the file';
      return { ok: true, message: `Saved ${name}` };
    }
    if (r && r.canceled) return { ok: false, canceled: true };
    return { ok: false, message: DIAG_ERRORS[r && r.code] || 'The file could not be saved.' };
  } catch (_) {
    return { ok: false, message: 'The file could not be saved.' };
  }
}
