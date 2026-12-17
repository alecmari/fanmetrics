'use strict';

// 3.5 rewire — Import-CSV overlay fidelity test (mirrors tests/export-fidelity.js).
//
// The single-file Import modal was rebuilt as overlays/import-csv.js — a
// MULTI-FILE staging overlay (D4). This test renders renderImportModal(state,
// ctx) from a realistic multi-file VM and asserts:
//   - the overlay markers (modal-overlay, imp-modal, svc-row, imp-dropzone,
//     imp-files) are present, and renders nothing when closed
//   - service bubbles render for every supported service
//   - EACH staged file renders its own row with: a name, READ-ONLY auto-detect
//     chips (service + file-type labels), a status pill, and a per-file diff
//   - the auto-detect label is READ-ONLY (Q50): NO override <select> dropdown
//   - per-file commit actions (import-commit-file) + commit-all render when a
//     file is committable; an already-imported file is NOT committable
//   - error + committed states render their own affordances
//   - ALL CSV-derived text is escaped

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadOverlay() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'overlays', 'import-csv.js')
  );
  return mod.renderImportModal;
}

// A multi-file staging VM: one previewed-committable file, one already-imported
// file, one errored file, one committed file.
function multiFileState() {
  return {
    importState: {
      open: true,
      service: 'spotify',
      files: [
        {
          name: 'audience-timeline.csv',
          path: '/tmp/audience-timeline.csv',
          service: 'spotify',
          detected: {
            serviceLabel: 'Spotify',
            formatLabel: 'Audience timeline · daily',
            dateRange: 'Jan 2024–May 2026',
            alreadyImported: false,
          },
          preview: {
            ok: true,
            token: 'tok-aud',
            counts: { newReleases: 0, newPoints: 0, newSnapshots: 812, noops: 0, errors: 0, totalRows: 812 },
            errors: [],
          },
          status: 'previewed',
          error: null,
        },
        {
          name: 'songs-<all>.csv',
          path: '/tmp/songs.csv',
          service: 'spotify',
          detected: {
            serviceLabel: 'Spotify',
            formatLabel: 'Songs · per-release · all-time',
            dateRange: null,
            alreadyImported: true,
          },
          preview: { ok: true, token: null, counts: { newReleases: 0, newPoints: 0, newSnapshots: 0, noops: 6, errors: 0, totalRows: 6 }, errors: [] },
          status: 'detected',
          error: null,
        },
        {
          name: 'broken.csv',
          path: '/tmp/broken.csv',
          service: null,
          detected: {},
          preview: null,
          status: 'error',
          error: 'Could not detect CSV service.',
        },
        {
          name: 'committed.csv',
          path: '/tmp/committed.csv',
          service: 'spotify',
          detected: { serviceLabel: 'Spotify', formatLabel: 'Songs · per-release', dateRange: null, alreadyImported: false },
          preview: { ok: true, token: 'tok-c', counts: { newReleases: 2, newPoints: 100, newSnapshots: 0, noops: 0, errors: 0, totalRows: 102 }, errors: [] },
          status: 'committed',
          result: { imported: 102, skipped: 0 },
          error: null,
        },
      ],
    },
  };
}

test('import overlay: renders nothing when closed (or no importState)', async () => {
  const renderImportModal = await loadOverlay();
  assert.equal(renderImportModal({ importState: { open: false } }, {}), '');
  assert.equal(renderImportModal({}, {}), '');
  assert.equal(renderImportModal(null, {}), '');
});

test('import overlay: shell markers + service bubbles render', async () => {
  const renderImportModal = await loadOverlay();
  const html = renderImportModal(multiFileState(), {});
  assert.match(html, /class="modal-overlay"/, 'overlay backdrop');
  assert.match(html, /class="modal imp-modal(?: [^"]*)?" data-glass data-modal-stop/, 'modal container remains the click-guarded glass host');
  assert.match(html, /data-action="import-close"/, 'close affordance');
  assert.match(html, /class="svc-row"/, 'service bubble row');
  assert.match(html, /data-action="import-select-service" data-service="spotify"/, 'Spotify bubble');
  assert.match(html, /data-service="apple"/, 'Apple Music bubble');
  assert.match(html, /data-service="youtube"/, 'YouTube Music bubble');
  assert.match(html, /class="dropzone imp-dropzone"[^>]*data-action="import-pick"/, 'multi-file dropzone picker');
  assert.match(html, /4 files added/, 'dropzone reflects the staged count');
});

test('import overlay: each staged file renders its own row', async () => {
  const renderImportModal = await loadOverlay();
  const html = renderImportModal(multiFileState(), {});
  // Four file cards.
  assert.equal((html.match(/class="imp-file"/g) || []).length, 4, 'one card per staged file');
  // Names render (escaped).
  assert.match(html, /audience-timeline\.csv/, 'audience file name');
  assert.match(html, /songs-&lt;all&gt;\.csv/, 'songs file name escaped');
  assert.match(html, /broken\.csv/, 'errored file name');
});

test('import overlay: READ-ONLY auto-detect chips (service + format), NO override dropdown (Q50)', async () => {
  const renderImportModal = await loadOverlay();
  const html = renderImportModal(multiFileState(), {});
  assert.match(html, /class="imp-detected"/, 'detected-chip container');
  assert.match(html, /Audience timeline · daily/, 'audience format label');
  assert.match(html, /Songs · per-release · all-time/, 'songs format label');
  assert.match(html, /Jan 2024–May 2026/, 'date-range chip');
  // Already-imported file shows the warn chip.
  assert.match(html, /class="imp-chip warn"[^>]*>Already imported/, 'already-imported warn chip');
  // Q50: detected format is a read-only LABEL, not an override dropdown.
  assert.doesNotMatch(html, /<select/, 'no override <select> dropdown');
  assert.doesNotMatch(html, /data-action="import-set-format"|data-action="import-override/, 'no format-override action');
});

test('import overlay: per-file status pills reflect each status', async () => {
  const renderImportModal = await loadOverlay();
  const html = renderImportModal(multiFileState(), {});
  assert.match(html, /imp-status-previewed/, 'previewed/ready pill');
  assert.match(html, /imp-status-error/, 'error pill');
  assert.match(html, /imp-status-committed/, 'committed pill');
});

test('import overlay: per-file diff renders counts + summary', async () => {
  const renderImportModal = await loadOverlay();
  const html = renderImportModal(multiFileState(), {});
  assert.match(html, /class="imp-diff"/, 'per-file diff block');
  assert.match(html, /812/, 'audience snapshot count rendered');
  assert.match(html, /class="imp-file-summary"/, 'per-file summary');
});

test('import overlay: commit actions — committable files only', async () => {
  const renderImportModal = await loadOverlay();
  const html = renderImportModal(multiFileState(), {});
  // The committable previewed file (token present, not already-imported) gets a
  // per-file commit button.
  assert.match(html, /data-action="import-commit-file" data-index="0"/, 'commit the previewed file');
  // The already-imported file (token null) is NOT committable.
  assert.doesNotMatch(html, /data-action="import-commit-file" data-index="1"/, 'no commit for already-imported file');
  // Commit-all renders because ≥1 file is committable.
  assert.match(html, /data-action="import-commit-all"/, 'commit-all action');
  // The committed file shows its imported result, no commit button.
  assert.match(html, /Imported 102 rows/, 'committed result line');
  assert.doesNotMatch(html, /data-action="import-commit-file" data-index="3"/, 'no re-commit on committed file');
});

test('import overlay: errored file shows its error + re-preview affordance', async () => {
  const renderImportModal = await loadOverlay();
  const html = renderImportModal(multiFileState(), {});
  assert.match(html, /class="imp-error"[^>]*>[\s\S]*Could not detect CSV service\./, 'error message rendered');
  // Path-backed errored file can re-preview.
  assert.match(html, /data-action="import-preview-file" data-index="2"/, 're-preview the errored file');
});

test('import overlay: footer flips to Done when every file is committed', async () => {
  const renderImportModal = await loadOverlay();
  const st = {
    importState: {
      open: true,
      service: 'spotify',
      files: [
        { name: 'a.csv', path: '/a.csv', detected: { serviceLabel: 'Spotify', formatLabel: 'Songs · per-release' }, preview: { ok: true, token: 't', counts: { newReleases: 1, newPoints: 0, newSnapshots: 0, noops: 0, errors: 0 } }, status: 'committed', result: { imported: 5, skipped: 0 } },
      ],
    },
  };
  const html = renderImportModal(st, {});
  assert.match(html, /data-action="import-close">Done</, 'Done footer when all committed');
  assert.doesNotMatch(html, /data-action="import-commit-all"/, 'no commit-all when everything is done');
});

test('import overlay: empty staging shows the pick prompt only', async () => {
  const renderImportModal = await loadOverlay();
  const html = renderImportModal({ importState: { open: true, service: 'spotify', files: [] } }, {});
  assert.match(html, /Choose CSV files to preview/, 'pick prompt');
  assert.doesNotMatch(html, /class="imp-files"/, 'no file list when empty');
  assert.doesNotMatch(html, /data-action="import-commit-all"/, 'no commit-all when empty');
});
