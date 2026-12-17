import { formatFullNumber } from '../lib.js';

// CSV import adapter — wraps window.api.csvImport.*.
//
// Preview shape from electron/csv-import/index.js buildPreview:
//   { ok, detected:{service,format}, preview:{ newReleases, newPoints,
//     newSnapshots, noops, errors, alreadyImported, totalRows, dateRange? },
//     token }
// Commit: { ok, imported, skipped, errors:[] }
//
// We normalize into a view-model the import-csv modal renders, preserving the
// auto-detected service/format and a human diff summary.

const SERVICE_LABELS = {
  spotify: 'Spotify',
  apple: 'Apple Music',
  amazon: 'Amazon Music',
  pandora: 'Pandora',
  youtube: 'YouTube Music',
};

// Keys MUST match the format strings emitted by electron/csv-import/index.js
// (detected.format): 'audience-timeline' | 'songs-alltime' | 'songs-28day' | 'songs'.
const FORMAT_LABELS = {
  'audience-timeline': 'Audience timeline · daily',
  'songs-alltime': 'Songs · per-release · all-time',
  'songs-28day': 'Songs · per-release · 28-day',
  songs: 'Songs · per-release',
};

function mapPreview(raw) {
  if (!raw) return { error: 'No response from importer.' };
  if (raw.error) return { error: raw.error };
  if (raw.canceled) return { canceled: true };
  const p = raw.preview || {};
  const detected = raw.detected || {};
  const num = (v) => Number(v || 0);
  return {
    ok: raw.ok === true,
    token: raw.token || null,
    serviceId: detected.service || null,
    serviceLabel: SERVICE_LABELS[detected.service] || detected.service || 'Unknown service',
    formatId: detected.format || null,
    formatLabel: FORMAT_LABELS[detected.format] || detected.format || 'Unknown format',
    alreadyImported: p.alreadyImported === true,
    dateRange: p.dateRange || null,
    counts: {
      newReleases: num(p.newReleases),
      newPoints: num(p.newPoints),
      newSnapshots: num(p.newSnapshots),
      // Existing same-day metric points a corrected re-import will overwrite
      // (replace mode). Distinct from `noops` (genuinely unchanged rows).
      updatedPoints: num(p.updatedPoints),
      noops: num(p.noops),
      errors: Array.isArray(p.errors) ? p.errors.length : num(p.errors),
      totalRows: num(p.totalRows),
    },
    errors: Array.isArray(p.errors)
      ? p.errors.map((e) => ({ row: e.row != null ? e.row : null, reason: e.reason || String(e) }))
      : [],
  };
}

export function summarizeCounts(counts) {
  if (!counts) return '';
  const parts = [];
  if (counts.newReleases) parts.push(`${formatFullNumber(counts.newReleases)} new release${counts.newReleases === 1 ? '' : 's'}`);
  if (counts.newPoints) parts.push(`${formatFullNumber(counts.newPoints)} metric point${counts.newPoints === 1 ? '' : 's'}`);
  if (counts.newSnapshots) parts.push(`${formatFullNumber(counts.newSnapshots)} snapshot${counts.newSnapshots === 1 ? '' : 's'}`);
  if (counts.updatedPoints) parts.push(`${formatFullNumber(counts.updatedPoints)} updated`);
  if (counts.noops) parts.push(`${formatFullNumber(counts.noops)} already imported`);
  return parts.join(' · ') || 'No changes detected.';
}

export async function pickAndPreview(accountId, opts) {
  if (!window.api?.csvImport?.pickAndPreview) return { error: 'CSV import is not available.' };
  try {
    const raw = await window.api.csvImport.pickAndPreview(accountId, opts || null);
    return mapPreview(raw);
  } catch (e) {
    return { error: e.message || String(e) };
  }
}

// Preview a CSV at a known path (no dialog). Used by the multi-file modal to
// (re)preview an already-staged file without re-opening the native dialog, and
// by tests/automation. Returns the same normalized mapPreview shape.
export async function previewPath(accountId, filePath, opts) {
  if (!window.api?.csvImport?.previewPath) return { error: 'CSV import is not available.' };
  try {
    const raw = await window.api.csvImport.previewPath(accountId, filePath, opts || null);
    return mapPreview(raw);
  } catch (e) {
    return { error: e.message || String(e) };
  }
}

// Last path segment of a filesystem path (cross-platform: handles / and \).
// The native pick dialog returns absolute paths; the modal shows the basename.
export function baseName(filePath) {
  if (!filePath) return '';
  const parts = String(filePath).split(/[\\/]/);
  return parts[parts.length - 1] || String(filePath);
}

export async function commitImport(accountId, token, opts) {
  if (!window.api?.csvImport?.commit) return { error: 'CSV import is not available.' };
  try {
    const raw = await window.api.csvImport.commit(accountId, token, opts || null);
    if (!raw || raw.error) return { error: (raw && raw.error) || 'Commit failed.' };
    return {
      ok: raw.ok === true,
      imported: Number(raw.imported || 0),
      skipped: Number(raw.skipped || 0),
      errors: Array.isArray(raw.errors) ? raw.errors : [],
    };
  } catch (e) {
    return { error: e.message || String(e) };
  }
}

export const IMPORT_SERVICES = [
  { id: 'spotify', name: 'Spotify' },
  { id: 'apple', name: 'Apple Music' },
  { id: 'amazon', name: 'Amazon Music' },
  { id: 'pandora', name: 'Pandora' },
  { id: 'youtube', name: 'YouTube Music' },
];
