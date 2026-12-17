'use strict';

// 1.5.4 item 154-1 — renderer honesty.
//
// Automated scraping and post refresh are refused on an installed build, but
// the owner-driven For-Artists capture window remains available. The renderer
// must keep those capability facts separate: live capture controls, disabled
// scrape controls, and handlers that agree with each respective affordance.
//
// This file drives the REAL render functions (they are pure HTML-string
// producers, which is exactly what makes this testable without a DOM) with
// automated scraping disabled and asserts on the emitted markup.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = path.join(ROOT, 'renderer', 'social');

// ── The shared copy module ───────────────────────────────────────────────────

test('154-1: the moved copy is stated once, in one module', async () => {
  const mod = await import('file://' + path.join(R, 'components', 'collection-moved.js'));
  // 1.8.4 (owner ruling 2026-11-20): two cases, the collector Mac and every other Mac.
  assert.match(mod.COLLECTION_MOVED_LABEL, /^Sweeps run on the team’s collector Mac$/);
  assert.match(mod.COLLECTION_MOVED_COPY, /^Sweeps run on the team’s collector Mac\./);
  assert.match(mod.COLLECTOR_HERE_COPY, /This Mac is the team’s collector/);
  assert.equal(mod.collectionRoleCopy({ automatedScrapingEnabled: true }), mod.COLLECTOR_HERE_COPY);
  assert.equal(mod.collectionRoleCopy({ automatedScrapingEnabled: false }), mod.COLLECTION_MOVED_COPY);
  assert.equal(mod.collectionRoleCopy(null), mod.COLLECTION_MOVED_COPY, 'fails closed to the non-collector sentence');
  assert.ok(!/scraper app/i.test(mod.COLLECTION_MOVED_COPY + mod.COLLECTION_MOVED_LABEL));
  // Product voice: names Fanmetrics' own successor, never a machine, a
  // person, or the org tenant.
  assert.ok(!/Green Door/i.test(mod.COLLECTION_MOVED_COPY));
  assert.ok(!/mac mini/i.test(mod.COLLECTION_MOVED_COPY));
});

test('154-1 corrected: automated scraping attrs disable and title, and are empty when enabled', async () => {
  const { automatedScrapingDisabledAttrs, COLLECTION_MOVED_LABEL } =
    await import('file://' + path.join(R, 'components', 'collection-moved.js'));
  assert.equal(automatedScrapingDisabledAttrs(true), '');
  const off = automatedScrapingDisabledAttrs(false);
  assert.match(off, /\bdisabled\b/);
  assert.match(off, /aria-disabled="true"/);
  assert.ok(off.includes(COLLECTION_MOVED_LABEL), 'the reason must be reachable as a title');
});

test('154-1 corrected: automated scraping fails closed and manual capture defaults available', async () => {
  const { automatedScrapingEnabledFrom, manualCaptureWindowAvailableFrom } =
    await import('file://' + path.join(R, 'components', 'collection-moved.js'));
  assert.equal(automatedScrapingEnabledFrom({ automatedScrapingEnabled: true }), true);
  assert.equal(automatedScrapingEnabledFrom({ buildIdentity: { automatedScrapingEnabled: true } }), true);
  assert.equal(automatedScrapingEnabledFrom({ automatedScrapingEnabled: false }), false);
  assert.equal(automatedScrapingEnabledFrom({}), false);
  assert.equal(automatedScrapingEnabledFrom(null), false);
  assert.equal(automatedScrapingEnabledFrom({ automatedScrapingEnabled: 'yes' }), false);

  assert.equal(manualCaptureWindowAvailableFrom({ automatedScrapingEnabled: false }), true,
    'the automation switch must not hide manual capture');
  assert.equal(manualCaptureWindowAvailableFrom({ buildIdentity: { manualCaptureWindowAvailable: true } }), true);
  assert.equal(manualCaptureWindowAvailableFrom({ buildIdentity: { manualCaptureWindowAvailable: false } }), false);
  assert.equal(manualCaptureWindowAvailableFrom({}), true);
  assert.equal(manualCaptureWindowAvailableFrom(null), true);
});

// ── The boot seam: how the renderer learns the flag ──────────────────────────

test('154-1 corrected: buildCtx threads distinct automated and manual capability flags', () => {
  const src = fs.readFileSync(path.join(R, 'ctx', 'build-ctx.js'), 'utf8');
  const keysBlock = src.slice(
    src.indexOf('GLOBAL_CTX_KEYS = ['),
    src.indexOf('];', src.indexOf('GLOBAL_CTX_KEYS = [')),
  );
  assert.match(keysBlock, /'automatedScrapingEnabled'/);
  assert.match(keysBlock, /'manualCaptureWindowAvailable'/);
  assert.match(src, /automatedScrapingEnabled:\s*!!\(state\.buildIdentity && state\.buildIdentity\.automatedScrapingEnabled === true\)/,
    'automated scraping must default to disabled');
  assert.match(src, /manualCaptureWindowAvailable:\s*!\(state\.buildIdentity && state\.buildIdentity\.manualCaptureWindowAvailable === false\)/,
    'manual capture remains available unless a build explicitly says otherwise');
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

// ── Surface 2 · the Connections screen ───────────────────────────────────────

async function renderCaptureRow({ automatedScrapingEnabled = false, manualCaptureWindowAvailable = true } = {}) {
  const mod = await import('file://' + path.join(R, 'screens', 'connections', 'view.js'));
  // renderConnectionsView builds every card from vm.apiVMs; a capture-section
  // row is the one that carries the Open & Collect affordance.
  const vm = {
    apiVMs: [{
      platform: 'spotify', displayName: 'Spotify for Artists', accountId: 'acct-1',
      section: 'capture', captureKind: 'streaming', authModel: 'capture',
      connected: true, rowCount: 42, lastCaptureIso: null,
    }],
    apiCatalogueUnavailable: false,
  };
  return mod.renderConnectionsView(vm, { automatedScrapingEnabled, manualCaptureWindowAvailable });
}

test('154-1 corrected CONNECTIONS: Open & Collect stays live while automated scraping is disabled', async () => {
  const html = await renderCaptureRow({ automatedScrapingEnabled: false });
  assert.ok(!/Sweeps run on the team’s collector Mac/.test(html));
  assert.match(html, /in the in-app capture window\. Each collection/);
  const idx = html.indexOf('data-action="connections-open-capture"');
  assert.ok(idx > 0);
  assert.ok(!/\bdisabled\b/.test(html.slice(idx, idx + 400)));
});

test('154-1 corrected CONNECTIONS: explicit capture unavailability is still honest', async () => {
  const html = await renderCaptureRow({ manualCaptureWindowAvailable: false });
  const idx = html.indexOf('data-action="connections-open-capture"');
  assert.ok(idx > 0);
  assert.match(html.slice(idx, idx + 400), /\bdisabled\b/);
});



// ── Surface 4 · Settings → Collector schedule ────────────────────────────────

// 2026-09-25 optimize-16 w1a: the Collector node page is retired; its live
// schedule controls moved to Settings › Connections & keys › Schedule
// (renderSchedulePanel). Where this app does not collect, the inert panel of
// "stored, not applied" controls is DELETED (DESIGN-1.6 §5.9) and replaced by
// one sentence of effective state with no control.
async function renderCollector(automatedScrapingEnabled) {
  const mod = await import('file://' + path.join(R, 'screens', 'settings', 'sections', 'collector.js'));
  return mod.renderSchedulePanel(
    { autoScrapeEnabled: true, scrapingFrequency: 'weekly', autoScrapeHour: 9, scrapingDayOfWeek: 'sun' },
    [{ id: 'a1', name: 'Delia Marsh' }],
    automatedScrapingEnabled,
  );
}

test('154-1 SETTINGS: the auto-refresh toggle is replaced by one statement of effective state', async () => {
  const html = await renderCollector(false);
  assert.match(html, /does not collect on a schedule/);
  assert.ok(!/data-action="sn-cap-/.test(html),
    'a switch that cannot change anything is a dead control — it must not render');
  assert.ok(!/inactive while refresh is off/.test(html), 'no dead dependent rows');
});

test('154-1 SETTINGS: enabled builds still render the live toggle', async () => {
  const html = await renderCollector(true);
  assert.match(html, /data-action="sn-cap-auto"/);
  assert.match(html, /data-action="sn-cap-hour"/, 'the live run hour keeps its home');
  assert.match(html, /Runs every Sunday at 09:00 on this Mac\./, 'effective state is stated');
});

// ── The handlers no-op ───────────────────────────────────────────────────────
//
// Static pins: these handlers are async, reach window.api, and are registered
// through the delegated route registry, so the cheap, durable assertion is that
// each one's FIRST substantive statement is the refusal.

test('154-1 corrected HANDLERS: manual capture remains available while automation still refuses', () => {
  const manualCaptureCases = [
    ['screens/connections/handlers.js', "'connections-open-capture'"],
  ];
  for (const [file, action] of manualCaptureCases) {
    const src = fs.readFileSync(path.join(R, file), 'utf8');
    const at = src.indexOf(`  ${action}: async (`);
    assert.ok(at > 0, `${file} must still register ${action}`);
    const body = src.slice(at, at + 900);
    assert.match(body, /if \(!manualCaptureWindowAvailableFrom\(ctx\)\) return;/,
      `${action} must only use the manual-capture availability guard`);
    assert.ok(!/automatedScrapingEnabledFrom/.test(body),
      `${action} must not share the automated-scraping guard`);
  }
  const automatedCases = [
    ['screens/content/handlers.js', "'content-post-refresh'"],
    ['screens/settings/sections/collector.js', "'sn-cap-auto'"],
  ];
  for (const [file, action] of automatedCases) {
    const src = fs.readFileSync(path.join(R, file), 'utf8');
    const at = src.indexOf(`  ${action}: async (`);
    assert.ok(at > 0, `${file} must still register ${action}`);
    const body = src.slice(at, at + 900);
    assert.match(
      body, /if \(!automatedScrapingEnabledFrom\(ctx\)\) return;/,
      `${action} in ${file} must refuse when automated scraping is disabled`,
    );
  }
});

test('154-1 corrected HANDLERS: both capability guards come from the shared module', () => {
  for (const file of [
    'screens/connections/handlers.js',
  ]) {
    const src = fs.readFileSync(path.join(R, file), 'utf8');
    assert.match(src, /manualCaptureWindowAvailableFrom.*from '.*components\/collection-moved\.js'/s);
  }
  for (const file of [
    'screens/content/handlers.js',
    'screens/settings/sections/collector.js',
  ]) {
    const src = fs.readFileSync(path.join(R, file), 'utf8');
    assert.match(src, /automatedScrapingEnabledFrom.*from '.*components\/collection-moved\.js'/s);
  }
});
