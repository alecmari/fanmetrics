'use strict';

// SECTIONS: Data · Coverage & capture health · What backs these totals.
//
// These two print the document's own evidence, which is why they sit last in the
// arc, immediately before the colophon.
//
// COVERAGE IS A SNAPSHOT-GAP CLAIM, not an uptime claim. loadCoverage reports
// which days inside the window actually have captures per connection. A gap is a
// day nobody looked, not a day nothing happened, and the difference is the whole
// reason this section is in a report at all: a reader who cannot see the gaps
// will read a flat line as stability.
//
// WHAT BACKS THESE TOTALS is capture LINEAGE, never performance. loadSyncStatus
// carries, per service, the last import instant and the origin of that import
// (`imported` from a file, `passive` from a capture, `api` from a connected
// API). Printing it distinguishes two dates readers routinely conflate: when the
// data was brought in, and how far through time the data itself runs. Nothing
// here is a throughput or a success-rate boast — it is provenance.
//
// E-9: loadCoverage is the Coverage screen's read; loadSyncStatus is the Sync/
// Connections screen's read.

const { okSection, emptySection, block } = require('../section');
const { reportConnectionLabel } = require('../platform-labels');
const {
  makeHonesty, scopeLine, source, limit, windowDays, windowLimit, captureDay, throughFor,
} = require('../honesty');

// ── Data · Coverage & capture health ────────────────────────────────────────
function serializeCoverage(entry, ctx) {
  const { loadCoverage } = require('../../read-models/coverage-read-model');

  // WINDOW-CAPABLE, in the same three-source order Catalog momentum uses: an
  // explicit per-section param, else the report's own period, else the
  // historical 30-day default. Coverage answering a different number of days
  // from the one on the cover is precisely the mismatch this control exists to
  // remove — a reader checking whether a 90-day report has 90 days of captures
  // behind it must be shown 90 days of coverage.
  const span = Number.isInteger(ctx.params && ctx.params.windowDays)
    ? ctx.params.windowDays
    : (windowDays(ctx) || 30);
  // w0-4: the span ends on the artist's newest capture (ctx.captureClock), the
  // same day the cover's period ends on — never on today.
  const covOpts = { windowDays: span };
  if (ctx.captureClock) covOpts.now = `${ctx.captureClock}T23:59:59.999Z`;
  const vm = loadCoverage(ctx.accountId, covOpts) || {};
  const accounts = Array.isArray(vm.accounts) ? vm.accounts : [];
  // w0-4: as-of is the newest captured day any connection shows — never the
  // read's `generatedAt` (the instant it ran).
  const coverageThrough = captureDay(accounts.flatMap((a) => (Array.isArray(a && a.platforms) ? a.platforms : []))
    .map((p) => p && p.lastSnapshotDate));

  const honesty = {
    asOf: coverageThrough,
    scope: scopeLine(ctx),
    sources: [source('Capture ledger on this device', 'capture', coverageThrough)],
    stale: [],
    limits: [limit('days examined', Number.isFinite(vm.windowDays) ? vm.windowDays : span, null,
      'Coverage is reported over this many days back from the report’s as-of date.')],
    orientationTotals: [],
    methods: [
      'A gap is a day with no capture. It means nobody looked that day — it does not mean nothing happened.',
    ],
  };

  if (!vm.generatedAt) {
    return emptySection(entry, ctx,
      'The capture ledger could not be read, so coverage cannot be reported.',
      { ...honesty, asOf: null });
  }
  if (!accounts.length) {
    return emptySection(entry, ctx,
      'No connections have captures inside this window, so there is no coverage to report.',
      honesty);
  }

  const connections = accounts.reduce((n, a) => n + ((a && Array.isArray(a.platforms)) ? a.platforms.length : 0), 0);

  return okSection(entry, ctx, {
    headline: {
      sentence: 'Coverage below shows which days actually have captures behind them.',
      figure: connections || null,
      unit: 'connections',
      basis: 'count',
    },
    blocks: [block({
      kind: 'coverage-grid',
      title: 'Capture coverage',
      caption: 'One row per connection. Hatched cells are days with no capture.',
      provenance: `Over ${Number.isFinite(vm.windowDays) ? vm.windowDays : span} days.`,
      data: accounts,
    })],
    entities: {
      platformKeys: accounts.flatMap((a) => (Array.isArray(a && a.platforms) ? a.platforms : []))
        .map((p) => p && (p.platformKey || p.basePlatform)).filter(Boolean),
    },
    honesty: makeHonesty(honesty),
  });
}

// ── Data · What backs these totals ──────────────────────────────────────────
function serializeWhatBacksTotals(entry, ctx) {
  const { loadSyncStatus } = require('../../read-models/sync-read-model');

  const vm = loadSyncStatus(ctx.accountId) || {};
  const platforms = Array.isArray(vm.platforms) ? vm.platforms : [];
  const withHistory = platforms.filter((p) => p && p.lastSyncedAt);

  const honesty = {
    // w0-4, repaired r4 (2026-09-25 optimize-16 w0r): how far the CAPTURES of
    // the services this section lists run (the capture clock's per-service
    // dates), never the import instant `lastSyncedAt` — an import is when a
    // file was brought in, not a capture date, and a file imported today can
    // end weeks ago. The import time stays in the lineage table, named as such.
    asOf: throughFor(ctx, withHistory.map((p) => p && p.platformKey)),
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: withHistory.map((p) => source(
      // optimize-16 item 53: the connection's owner-language name, not its raw key.
      p.platformKey ? reportConnectionLabel(p.platformKey) : 'a service',
      p.latestSourceOrigin || 'imported',
      // r4 (2026-09-25 optimize-16 w0r): the service's newest CAPTURE day, not
      // its import instant — the colophon lists sources as captures with their
      // date. The import time is printed in the lineage table below.
      throughFor(ctx, [p.platformKey]),
    )),
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Import time is when the data was brought in. It is not how far through time the data runs — a file imported today can end weeks ago.',
      'Origin says how each service’s figures arrived: from a file, from a capture, or from a connected service.',
    ],
  };

  // NOT WINDOW-CAPABLE, AND INHERENTLY SO. `loadSyncStatus` reports the LAST
  // import per service — one instant each, not a series — so there is nothing
  // for a period to narrow. Saying so matters more here than almost anywhere:
  // this is the section a reader turns to in order to check what backs the
  // figures above, and an unstated period would make its dates look like the
  // report's own.
  const noWindow = windowLimit(ctx,
    'This is the last import recorded per service, not a measurement across a span, so the report’s period does not narrow it.');
  if (noWindow) honesty.limits.push(noWindow);

  if (!withHistory.length) {
    return emptySection(entry, ctx,
      'No streaming data has been brought in for this artist yet, so there is no lineage to show.',
      honesty);
  }

  if (Number.isFinite(vm.totalImports)) {
    honesty.limits.push(limit('imports recorded', vm.totalImports, null,
      'Every import this device has recorded for this artist.'));
  }

  return okSection(entry, ctx, {
    headline: {
      sentence: withHistory.length === 1
        ? 'One service backs the streaming figures in this report.'
        : `${withHistory.length} services back the streaming figures in this report.`,
      figure: Number.isFinite(vm.totalImports) ? vm.totalImports : withHistory.length,
      unit: Number.isFinite(vm.totalImports) ? 'imports' : 'services',
      basis: 'count',
    },
    blocks: [block({
      kind: 'lineage-table',
      title: 'Where these figures came from',
      caption: 'Per service: when it was last brought in, and how it arrived.',
      provenance: 'Same read as the Connections screen.',
      data: { platforms, totalImports: vm.totalImports || 0, lastSyncedAt: vm.lastSyncedAt || null },
    })],
    entities: { platformKeys: withHistory.map((p) => p.platformKey).filter(Boolean) },
    honesty: makeHonesty(honesty),
  });
}

module.exports = { serializeCoverage, serializeWhatBacksTotals };
