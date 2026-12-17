'use strict';

// Release 18 sync-wire, fix round 4.
//
// Pins:
//   (a) MEDIUM. The main computer's Spotify Web API sweep before the team
//       cutover (unleased) runs through runUnderServiceLease's counted
//       unleased branch, driven through the REAL runScraper: while the sweep
//       runs it is counted (a seed run's E_SEED_WRITE_ACTIVE, the cutover's
//       drain and its re-plan all see it), a cutover being recorded holds it
//       until it settles, and with team capture off nothing changes (no count,
//       no wait).
//   (b) LOW. An unleased capture window's import is refused (E_CAPTURE_CUTOVER)
//       only when the team cutover was recorded while the window was open.
//       Sync stopped or paused, an unknown standing or team capture switched
//       off since the window opened: it imports as before (counted).

delete process.env.SA_TEAM_CAPTURE;
delete process.env.SA_SERVICE_EDITIONS;
// The runner's collection switch (test override, as scripts/test-isolated.sh sets it).
process.env.SA_ENABLE_COLLECTION = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('r18-fix4');
installElectronStub(BASE);
{
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
}
process.on('exit', () => cleanup(BASE));

const flags = require('../electron/v2/sync/team-flags');
const teamCapture = require('../electron/capture/team-capture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(2);
  }
}

// ── (a) the real runScraper, its collaborators stubbed ──────────────────────

function stub(rel, exportsObj) {
  const resolved = require.resolve(rel);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj };
}

function stubRunnerDeps(scrape) {
  stub('../electron/store', {
    isTombstoned: () => false,
    loadSettings: () => ({ youtubeApiKey: '', apifyToken: '', autoScrapePerArtist: {} }),
    loadAccounts: () => ({ accounts: [{ id: 'acct1', name: 'Test Artist', platforms: { spotify: { enabled: true, url: 'https://open.spotify.com/artist/abc' } } }] }),
    loadLatestData: () => null,
    saveAnalyticsData: async () => {},
    updateAccount: async () => {},
  });
  stub('../electron/usage-tracker', { COST_ESTIMATES: { spotify: { total: 0 } }, logScrapeRun: () => {} });
  stub('../electron/comments-runner', { runCommentsScrape: async () => {} });
  stub('../src/utils/normalize', (base, raw) => raw);
  stub('../electron/v2/ingest/scrape-runs-mirror', {
    mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
    RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
    STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
  });
  stub('../electron/sheets-sync', { runSheetsSync: async () => ({}), buildSnapshotForArtist: () => ({}) });
  stub('../electron/sheets-sync-state', { recordSheetsSync: () => {} });
  stub('../src/scrapers/spotify.js', { scrape, isConfigured: () => true });
}

function freshRunner() {
  delete require.cache[require.resolve('../electron/scraper-runner')];
  delete require.cache[require.resolve('../electron/scrape-gate')];
  return require('../electron/scraper-runner');
}

// A sweep whose scrape waits on a gate, recording what team-capture saw.
function gatedSweep() {
  let letGo;
  const gate = new Promise((r) => { letGo = r; });
  const seen = { called: 0, inFlight: null };
  const scrape = async () => {
    seen.called += 1;
    seen.inFlight = teamCapture.unleasedWritesInFlight();
    await gate;
    return { profile: { username: 'artist', followers: 1000 }, recent_posts: [] };
  };
  return { scrape, seen, letGo };
}

function resetTeam() {
  teamCapture._resetForTests();
  teamCapture.configureTeamCapture({ unleasedNow: null });
  flags._resetForTests();
}

test('fix 4a (medium): the main computer’s unleased Spotify sweep, through the real runScraper, is counted while it runs; the cutover drain waits for it', async () => {
  resetTeam();
  try {
    teamCapture.configureTeamCapture({ enabled: true, unleasedNow: () => true });
    assert.equal(teamCapture.teamLockApplies('spotify'), false, 'before the cutover the main computer writes unleased');
    const { scrape, seen, letGo } = gatedSweep();
    stubRunnerDeps(scrape);
    const runner = freshRunner();
    const serialBefore = teamCapture.unleasedWriteSerial();
    const run = runner.runScraper('acct1', 'spotify', null, { parentRunId: 'fix4-a' });
    await waitFor(() => seen.called === 1, 'the sweep’s scrape to start');
    // Before the fix: 0 and the serial unchanged (the sweep bypassed the count),
    // so a seed run, the cutover's drain and its re-plan all missed it.
    assert.equal(seen.inFlight, 1, 'counted while it runs');
    assert.equal(teamCapture.unleasedWritesInFlight(), 1);
    assert.equal(teamCapture.unleasedWriteSerial(), serialBefore + 1, 'the cutover re-plans when it moved');
    assert.equal(await teamCapture.whenUnleasedWritesDrain(0), false, 'the cutover drain does not see it finished');
    const drained = teamCapture.whenUnleasedWritesDrain(5000);
    letGo();
    await run.catch(() => null);
    assert.equal(await drained, true, 'the drain resolves once the sweep lands');
    assert.equal(teamCapture.unleasedWritesInFlight(), 0);
  } finally {
    resetTeam();
  }
});

test('fix 4a: a sweep that starts while a cutover is being recorded waits for it, then decides (unleased and counted when none was recorded)', async () => {
  resetTeam();
  try {
    teamCapture.configureTeamCapture({ enabled: true, unleasedNow: () => true });
    const { scrape, seen, letGo } = gatedSweep();
    stubRunnerDeps(scrape);
    const runner = freshRunner();
    const release = teamCapture.holdUnleasedWrites();
    const run = runner.runScraper('acct1', 'spotify', null, { parentRunId: 'fix4-a2' });
    await sleep(30);
    assert.equal(seen.called, 0, 'held: nothing written while the cutover is recorded');
    release();
    await waitFor(() => seen.called === 1, 'the held sweep to start');
    assert.equal(seen.inFlight, 1, 'no cutover recorded: unleased, counted');
    letGo();
    await run.catch(() => null);
    assert.equal(teamCapture.unleasedWritesInFlight(), 0);
  } finally {
    resetTeam();
  }
});

test('fix 4a: with team capture off the sweep runs exactly as before (not counted, never held)', async () => {
  resetTeam();
  try {
    teamCapture.configureTeamCapture({ enabled: false, unleasedNow: () => true });
    const { scrape, seen, letGo } = gatedSweep();
    stubRunnerDeps(scrape);
    const runner = freshRunner();
    const serialBefore = teamCapture.unleasedWriteSerial();
    const release = teamCapture.holdUnleasedWrites();
    try {
      const run = runner.runScraper('acct1', 'spotify', null, { parentRunId: 'fix4-a3' });
      await waitFor(() => seen.called === 1, 'the sweep to start (not held)');
      assert.equal(seen.inFlight, 0, 'not counted');
      assert.equal(teamCapture.unleasedWriteSerial(), serialBefore);
      letGo();
      await run.catch(() => null);
    } finally {
      release();
    }
  } finally {
    resetTeam();
  }
});

// ── (b) the import of an unleased capture window ────────────────────────────

function unleasedWindow(host, { cutoverAtOpen = false } = {}) {
  const winRelease = teamCapture.beginUnleasedWrite('spotify');
  assert.equal(typeof winRelease, 'function', 'the window is counted at open');
  const seen = { built: 0, inFlight: null, marks: [] };
  const run = {
    runId: 'r-fix4', platform: 'spotify', accountId: 'acct-fix4',
    markImported: (x) => seen.marks.push(x),
    buildPayload: () => { seen.built += 1; seen.inFlight = teamCapture.unleasedWritesInFlight(); return null; },
  };
  host._setCurrentForTests({ run, importing: false, team: null, unleasedRelease: winRelease, unleasedCutoverAtOpen: cutoverAtOpen });
  return { seen, winRelease };
}

test('fix 4b (low): an unleased window imports as before when the reason changed for anything but a cutover; refused only when the cutover was recorded while it was open', async () => {
  const host = require('../electron/capture/capture-host');
  const settings = {};
  resetTeam();
  flags._setSettingsLoaderForTests(() => settings);
  try {
    let unleased = true;
    teamCapture.configureTeamCapture({ enabled: true, unleasedNow: () => unleased });

    // 1. Sync stopped / paused, or the standing unknown: unleasedNow says no,
    //    no cutover recorded. Before the fix: E_CAPTURE_CUTOVER, nothing saved.
    {
      const { seen, winRelease } = unleasedWindow(host);
      unleased = false;
      const r = await host.importCurrentRun();
      assert.notEqual(r && r.code, 'E_CAPTURE_CUTOVER', JSON.stringify(r));
      assert.equal(seen.built, 1, 'the import ran');
      assert.equal(seen.inFlight, 2, 'counted while it lands (window + import)');
      assert.deepEqual(r, { error: 'Nothing captured yet' });
      winRelease();
      host._setCurrentForTests(null);
    }

    // 2. Team capture switched off while the window was open: imports as before.
    {
      unleased = true;
      const { seen, winRelease } = unleasedWindow(host);
      teamCapture.configureTeamCapture({ enabled: false });
      const r = await host.importCurrentRun();
      assert.notEqual(r && r.code, 'E_CAPTURE_CUTOVER', JSON.stringify(r));
      assert.equal(seen.built, 1);
      winRelease();
      host._setCurrentForTests(null);
      teamCapture.configureTeamCapture({ enabled: true });
    }

    // 3. The cutover recorded while the window was open: refused, in words.
    {
      unleased = true;
      const { seen, winRelease } = unleasedWindow(host);
      settings.teamStreamingCutoverAt = '2026-10-26T12:00:00.000Z';
      unleased = false;
      assert.equal(teamCapture.cutoverRecorded(), true);
      const r = await host.importCurrentRun();
      assert.equal(r.code, 'E_CAPTURE_CUTOVER');
      assert.match(r.error, /not saved: the team switched to shared streaming history while this window was open/);
      assert.equal(seen.built, 0, 'nothing built, nothing saved');
      assert.equal(seen.marks.length, 1);
      winRelease();
      host._setCurrentForTests(null);
    }

    // 4. A window whose open already saw the record is not refused by it.
    {
      unleased = true;
      const { seen, winRelease } = unleasedWindow(host, { cutoverAtOpen: true });
      const r = await host.importCurrentRun();
      assert.notEqual(r && r.code, 'E_CAPTURE_CUTOVER', JSON.stringify(r));
      assert.equal(seen.built, 1);
      winRelease();
      host._setCurrentForTests(null);
    }
  } finally {
    host._setCurrentForTests(null);
    resetTeam();
  }
});

test('fix 4a: a sweep cancelled while held never scrapes once the hold ends', async () => {
  resetTeam();
  try {
    teamCapture.configureTeamCapture({ enabled: true, unleasedNow: () => true });
    const { scrape, seen, letGo } = gatedSweep();
    stubRunnerDeps(scrape);
    const runner = freshRunner();
    const release = teamCapture.holdUnleasedWrites();
    const caller = new AbortController();
    const run = runner.runScraper('acct1', 'spotify', null, { parentRunId: 'fix4-cancel' }, caller.signal);
    const settled = run.catch((e) => e);
    await sleep(30);
    caller.abort();
    release();
    await sleep(50);
    const calledAfterHold = seen.called;
    letGo();
    await settled;
    assert.equal(calledAfterHold, 0, 'the cancelled sweep did not scrape');
    assert.equal(teamCapture.unleasedWritesInFlight(), 0);
  } finally {
    resetTeam();
  }
});
