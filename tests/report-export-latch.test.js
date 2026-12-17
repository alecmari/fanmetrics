// tests/report-export-latch.test.js — BLOCKER B-1 (cold usability audit,
// 2026-08-28): "Explore → Report → Export PDF produces no file, no dialog, no
// toast and no console error, and the button then disables itself permanently
// with its label unchanged."
//
// ROOT CAUSE, reproduced live against the real app: the export chain is intact
// end-to-end — `x-rpt-export-pdf` → `_freshDocument` → `window.api.export.save`
// → `export:save` → validator → `_generatePdf` → disk — but
// `dialog.showSaveDialog(win, …)` attaches a WINDOW-MODAL SHEET whose promise
// does not settle until a human dismisses it. A sheet the reader cannot see
// therefore leaves the renderer awaiting forever: `exporting` stays latched, the
// three buttons stay disabled with their labels unchanged, and nothing is ever
// said. The export becomes indistinguishable from a dead button.
//
// This file pins the renderer half of the repair. The main-process half (the
// dialog is never attached to a window the reader cannot see) is pinned in
// tests/w5-export-ipc.test.js.
//
//   1 · the busy latch releases after SUCCESS, after a returned error, after a
//       thrown IPC call, and after a payload builder that throws
//   2 · every one of those failures says something typed — an export can no
//       longer end in silence
//   3 · a latched button SAYS it is latched ("Exporting…", aria-busy, and an
//       in-flight note), so a disabled button can never read as success
//   4 · a long-running export announces itself after WAIT_NOTICE_MS
//   5 · PDF, copy-link and Excel share ONE runner, so the three cannot drift
//
// Pure-module: no DOM. core/toast.js's `__SA_TOAST_SPY__` seam observes toasts
// and view.js is a string render, so nothing here needs a browser.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => pathToFileURL(path.join(ROOT, 'renderer/social', rel)).href;
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const loadActions = () => import(rendererUrl('screens/explore/report/actions.js'));
const loadReportView = () => import(rendererUrl('screens/explore/report/view.js'));

// ── Fixtures ────────────────────────────────────────────────────────────────

/** A minimal composed ReportDocument, shaped as electron/v2/report/compose.js
 *  documents it — one printable section so `buildExportSheets` yields tabs. */
function doc() {
  return {
    ok: true,
    cover: {
      artistName: 'Elias Thorne', periodLabel: 'last 90 days', asOf: '2026-08-28',
      scopeLine: 'artist total', sectionCount: 1,
    },
    sections: [{
      sectionId: 'audience.followers', title: 'Followers', status: 'ok', unit: 'half',
      blocks: [{ kind: 'table', rows: [{ platform: 'spotify', followers: 1200 }] }],
    }],
    colophon: { provenance: ['captures through 2026-08-28'] },
  };
}

const toasts = [];

/** Install a window.api whose export.save behaves as `saveImpl` says. */
function installApi(saveImpl) {
  globalThis.window = {
    api: {
      export: { save: saveImpl, copyLink: saveImpl },
      v2: {
        reportCompositions: {
          compose: async () => doc(),
          list: async () => ({ compositions: [] }),
          catalog: async () => ({ sections: [] }),
        },
        exportHistory: { list: async () => ({ exports: [] }) },
      },
    },
  };
}

function makeCtx() {
  return {
    activeArtistId: 'acct-1',
    artistName: 'Elias Thorne',
    exploreSeg: 'report',
    exploreRpt: { picks: [{ sectionId: 'audience.followers', params: {} }], windowDays: 90 },
    exploreReport: { doc: doc(), read: true, refusal: null, error: null },
    renders: 0,
    _render() { this.renders += 1; },
  };
}

test.before(() => {
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
});
test.beforeEach(() => { toasts.length = 0; });
test.after(() => {
  delete globalThis.__SA_TOAST_SPY__;
  delete globalThis.window;
});

const errText = () => toasts.filter((t) => t.kind === 'error').map((t) => t.text).join(' | ');

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE LATCH RELEASES ON EVERY EXIT
// ═══════════════════════════════════════════════════════════════════════════

test('B-1: a SUCCESSFUL export releases the latch and says where the file went', async () => {
  const { reportActions } = await loadActions();
  installApi(async () => ({ success: true, filePath: '/tmp/elias_thorne_report.pdf' }));
  const ctx = makeCtx();

  await reportActions['x-rpt-export-pdf'](null, ctx, 'click');

  assert.equal(ctx.exploreRpt.exporting, false, 'the latch is released after a success');
  assert.ok(toasts.some((t) => t.kind === 'success' && /elias_thorne_report\.pdf/.test(t.text)),
    'the reader is told where the artifact landed: ' + JSON.stringify(toasts));
});

test('B-1: an export that FAILS releases the latch and states the reason', async () => {
  const { reportActions } = await loadActions();
  installApi(async () => ({ error: 'Save dialog failed: no window' }));
  const ctx = makeCtx();

  await reportActions['x-rpt-export-pdf'](null, ctx, 'click');

  assert.equal(ctx.exploreRpt.exporting, false, 'a failed export re-enables the button');
  assert.match(errText(), /Export failed: Save dialog failed: no window/,
    'the failure is typed, not silent');
});

test('B-1: an export whose IPC call THROWS releases the latch and states the reason', async () => {
  const { reportActions } = await loadActions();
  installApi(async () => { throw new Error('EPIPE writing the workbook'); });
  const ctx = makeCtx();

  await reportActions['x-rpt-export-pdf'](null, ctx, 'click');

  assert.equal(ctx.exploreRpt.exporting, false, 'a thrown export re-enables the button');
  assert.match(errText(), /Export failed: EPIPE writing the workbook/);
});

test('B-1: a PAYLOAD BUILDER that throws is caught HERE, not by the generic dispatcher', async () => {
  // `buildExportHtml`/`buildExportSheets` run over a document composed at click
  // time and can meet a shape they do not know. That used to escape the action
  // entirely and land on app.js's dispatcher, which says only "Something went
  // wrong. Please try again." — a sentence naming neither the action nor the
  // reason. It is now an export failure with the real message, and — crucially
  // — the latch is still released, because the release lives in a `finally`.
  const { reportActions } = await loadActions();
  installApi(async () => ({ success: true, filePath: '/tmp/x.pdf' }));
  const ctx = makeCtx();
  const broken = doc();
  Object.defineProperty(broken, 'cover', {
    get() { throw new Error('cover is not a cover'); },
  });
  globalThis.window.api.v2.reportCompositions.compose = async () => broken;

  // The action must NOT reject — a rejection here is the dispatcher's generic
  // toast, which is exactly the outcome being fixed.
  await reportActions['x-rpt-export-pdf'](null, ctx, 'click');

  assert.equal(ctx.exploreRpt.exporting, false, 'the latch is released even when the builder throws');
  assert.match(errText(), /Export failed: cover is not a cover/);
});

test('B-1: a CANCELED save is silent but still releases the latch', async () => {
  const { reportActions } = await loadActions();
  installApi(async () => ({ success: false, reason: 'canceled' }));
  const ctx = makeCtx();

  await reportActions['x-rpt-export-pdf'](null, ctx, 'click');

  assert.equal(ctx.exploreRpt.exporting, false, 'a cancel re-enables the button');
  assert.equal(errText(), '', 'a cancel is the reader\'s own choice and earns no error');
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE EXCEL ACTION IS THE SAME RUNNER, NOT A SECOND COPY
// ═══════════════════════════════════════════════════════════════════════════

test('B-1: the Excel action releases the latch and reports its failures identically', async () => {
  const { reportActions } = await loadActions();
  installApi(async () => ({ error: 'Export generation failed: bad sheet' }));
  const ctx = makeCtx();

  await reportActions['x-rpt-export-excel'](null, ctx, 'click');

  assert.equal(ctx.exploreRpt.exporting, false);
  assert.match(errText(), /Export failed: Export generation failed: bad sheet/);
});

// 2026-09-25 optimize-16 w2b2 (u28): Copy link (a temporary-folder path) is retired (§1.6
// Share); PDF and Excel remain the two file exports behind the Share menu.
test('B-1: PDF and Excel both route through the ONE export runner', () => {
  const src = readSrc('renderer/social/screens/explore/report/actions.js');
  assert.ok(!/'x-rpt-copy-link'\s*:/.test(src), 'Copy link is retired');
  for (const verb of ['x-rpt-export-pdf', 'x-rpt-export-excel']) {
    const at = src.indexOf(`'${verb}'`);
    assert.ok(at > 0, `${verb} exists`);
    assert.match(src.slice(at, at + 900), /_runExport\(/,
      `${verb} goes through the shared runner — no second hand-copied try/finally`);
  }
  // Exactly one place clears the latch, so it cannot leak in one verb only.
  const releases = src.match(/exporting: false/g) || [];
  assert.equal(releases.length, 1, 'the latch is released in exactly ONE place');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 · A LATCHED BUTTON SAYS IT IS LATCHED
// ═══════════════════════════════════════════════════════════════════════════

// 2026-09-25 optimize-16 w2b2 (u28): the exports live behind ONE Share button and its menu.
// While an export runs the Share button itself says "Exporting…", is
// disabled, and the menu cannot be opened — the latch still says it is latched.
test('B-1: while exporting, the Share button says "Exporting…" rather than reading as success', async () => {
  const { renderReportSegment } = await loadReportView();
  const idle = makeCtx();
  idle.exploreRpt = { ...idle.exploreRpt, shareOpen: true };
  const idleHtml = renderReportSegment({}, idle);
  assert.match(idleHtml, />Export PDF</);
  assert.match(idleHtml, />Export data \(Excel\)</);
  assert.ok(!/Exporting…/.test(idleHtml), 'an idle panel does not claim to be exporting');
  assert.ok(!/aria-busy/.test(idleHtml), 'and is not marked busy');

  const busy = makeCtx();
  busy.exploreRpt = { ...busy.exploreRpt, exporting: true, shareOpen: true };
  const busyHtml = renderReportSegment({}, busy);
  assert.match(busyHtml, /aria-busy="true"/, 'the share group is marked busy');
  assert.ok(!/>Export PDF</.test(busyHtml), 'the menu is not offered mid-export');
  assert.match(busyHtml, /data-action="x-rpt-share-toggle"[^>]*disabled[^>]*>[\s\S]*?Exporting…<\/button>/,
    'the one Share control names the state it is in');
  assert.match(busyHtml, /Waiting for you to choose where to save/,
    'and the note says what the app is actually waiting for');
  assert.match(busyHtml, /role="status"/, 'announced to assistive tech, not only drawn');
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 · A LONG WAIT IS ANNOUNCED
// ═══════════════════════════════════════════════════════════════════════════

test('B-1: an export still in flight after the wait threshold announces itself', async (t) => {
  const { reportActions } = await loadActions();
  let release;
  installApi(() => new Promise((res) => { release = res; }));
  const ctx = makeCtx();

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const running = reportActions['x-rpt-export-pdf'](null, ctx, 'click');
  // Let the compose + payload build settle so the IPC call is genuinely pending.
  for (let i = 0; i < 20; i++) await Promise.resolve();

  assert.equal(ctx.exploreRpt.exporting, true, 'the export is still in flight');
  assert.equal(toasts.length, 0, 'nothing is said before the threshold');

  t.mock.timers.tick(12000);
  assert.ok(toasts.some((x) => /save dialog is waiting/i.test(x.text)),
    'after the threshold the reader is told a save dialog is waiting: ' + JSON.stringify(toasts));

  t.mock.timers.reset();
  release({ success: true, filePath: '/tmp/x.pdf' });
  await running;
  assert.equal(ctx.exploreRpt.exporting, false, 'and the latch still releases afterwards');
});

test('B-1: the wait notice is cleared on the way out — it cannot fire after the export ended', () => {
  const src = readSrc('renderer/social/screens/explore/report/actions.js');
  assert.match(src, /const WAIT_NOTICE_MS = \d+/, 'the threshold is a named constant');
  assert.match(src, /clearTimeout\(waitNotice\)/, 'the timer is cleared in the finally');
  const fin = src.slice(src.indexOf('clearTimeout(waitNotice)'));
  assert.match(fin.slice(0, 200), /exporting: false/,
    'the same finally that clears the timer releases the latch');
});
