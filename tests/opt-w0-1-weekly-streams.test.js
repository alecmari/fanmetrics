'use strict';

// optimize-16 wave 0 · unit 0.1 — the ONE honest weekly streams definition
// (presentation/weekly-streams.js) and the discography read model that uses
// it. Every fixture below is REAL data from a clone of the owner's DB taken
// 2026-09-24, so these tests pin the numbers the owner actually saw:
//   • Paper Lanterns read "+1,647 streams · since May 25": the window was
//     anchored on SoundCloud, dead since May 25 and contributing 0. Honest:
//     +1,881 over Sep 12–21 (Spotify 1,324 · YouTube 300 · Apple 234 ·
//     Amazon 22 · Pandora 1), SoundCloud named "not captured since May 25".
//   • Apple restated its lifetime counts around Sep 12 (Cooler 10,734 →
//     9,693; Delia's songs dropped ~7% and stayed down). Keep-the-max hid it
//     and froze Apple's weekly change at 0.
//   • The Quiet Acres' per-week chart plotted YouTube tracks being first
//     captured (16,000 → 82,900, Jun 2–13) as a 66,900-stream week.
// numbers-17 U1 (2026-10-12): the definition is now PER PLATFORM — each
// platform's window ends on its own newest reading, the prior is the reading
// nearest to 7 days back and gains carry their span. The headline is ONE
// combined figure (`combined.gain`) = the sum of those per-platform gains,
// always shown with its per-platform breakdown, the services it covers and
// its span range (owner rule 4); there is no ambiguous top-level abs and no
// bare history row gain (history rows carry `combined` too). The pure tests
// below assert that contract; the read-model tests that pinned the old
// artist-wide sum (+1,881 over Sep 12–21) are marked todo for U2 (discography
// read model), which owns how those surfaces consume it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w0-1-weekly-streams-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const ws = require('../electron/v2/read-models/presentation/weekly-streams');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  loadDiscography, loadReleaseDetail, loadStreamsByService, _aliasMetricPlatformKeys,
} = require('../electron/v2/read-models/discography-read-model');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `w01-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-09-24T00:00:00.000Z';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const COOLER = 'a5d9e8ea-b200-4c31-bb1b-4686176d515c';

// Elias Thorne · Paper Lanterns: every release_metric_points row captured on or
// after 2026-05-18 (clone of the live DB taken 2026-09-24). [platform,
// captured_at, streams, source, payload_json trimmed to the basis fields].
const COOLER_ROWS = [
  ["amazon", "2026-05-18", 1531, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["applemusic", "2026-05-18", 7289, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["pandora", "2026-05-18", 318, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["soundcloud", "2026-05-18", 110, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["spotify", "2026-05-18", 54801, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["youtube", "2026-05-18", 3700, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["amazon", "2026-05-25", 1554, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["applemusic", "2026-05-25", 7606, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["pandora", "2026-05-25", 324, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["soundcloud", "2026-05-25", 110, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["spotify", "2026-05-25", 55622, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["youtube", "2026-05-25", 3800, "imported", "{\"source\":\"workbook-backfill\"}"],
  ["amazon", "2026-06-01", 1566, "imported", "{\"source\":\"imported\"}"],
  ["applemusic", "2026-06-01", 7760, "imported", "{\"source\":\"imported\"}"],
  ["pandora", "2026-06-01", 129, "imported", "{\"source\":\"imported\"}"],
  ["spotify", "2026-06-01", 56352, "imported", null],
  ["youtubemusic", "2026-06-01", 3900, "api", "{\"source\":\"scraped\"}"],
  ["spotify", "2026-06-02", 56471, "imported", null],
  ["youtubemusic", "2026-06-02", 3900, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-06-03", 3900, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-06-08", 4000, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-06-09", 797, "imported", "{\"source\":\"imported\"}"],
  ["youtubemusic", "2026-06-09", 4000, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-06-10", 4000, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-06-12", 4000, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-06-15", 4100, "api", "{\"source\":\"scraped\"}"],
  ["spotify", "2026-06-16", 58293, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-06-16", 4100, "api", "{\"source\":\"scraped\"}"],
  ["pandora", "2026-06-16T12:00:00.000Z", 337, "manual", null],
  ["spotify", "2026-06-16T12:00:00.000Z", 58110, "manual", null],
  ["applemusic", "2026-06-17", 8123, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":8123,\"period\":\"ltd\"}}"],
  ["youtubemusic", "2026-06-17", 4100, "api", "{\"source\":\"scraped\"}"],
  ["amazon", "2026-06-18", null, "passive", "{\"period\":\"last_7_days\",\"signals\":{}}"],
  ["pandora", "2026-06-18", 340, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["spotify", "2026-06-18", 58631, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-06-18", 4100, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-06-19", 4200, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-06-20", 8181, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":8181,\"period\":\"ltd\"}}"],
  ["spotify", "2026-06-20", 58884, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["applemusic", "2026-06-21", 8197, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":8197,\"period\":\"ltd\"}}"],
  ["spotify", "2026-06-21", 58997, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-06-21", 4200, "api", "{\"source\":\"scraped\"}"],
  ["amazon", "2026-06-22", null, "passive", "{\"period\":\"last_7_days\",\"signals\":{}}"],
  ["pandora", "2026-06-22", 344, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-06-22", 4200, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-06-23", 4200, "api", "{\"source\":\"scraped\"}"],
  ["spotify", "2026-06-24", null, "passive", "{\"period\":\"last_28_days\",\"signals\":{}}"],
  ["youtubemusic", "2026-06-24", 4200, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-06-26", 4200, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-06-27", 8341, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":8341,\"period\":\"ltd\"}}"],
  ["amazon", "2026-06-28", null, "passive", "{\"period\":\"last_7_days\",\"signals\":{}}"],
  ["pandora", "2026-06-28", 345, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["spotify", "2026-06-28", 59818, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["applemusic", "2026-06-29", 8377, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":8377,\"period\":\"ltd\"}}"],
  ["spotify", "2026-06-29", 60043, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-06-29", 4300, "api", "{\"source\":\"scraped\"}"],
  ["amazon", "2026-06-30", null, "passive", "{\"period\":\"last_7_days\",\"signals\":{}}"],
  ["pandora", "2026-06-30", 345, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-06-30", 4300, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-01", 4300, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-02", 4300, "api", "{\"source\":\"scraped\"}"],
  ["spotify", "2026-07-04", 60898, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["amazon", "2026-07-05", null, "passive", "{\"period\":\"last_7_days\",\"signals\":{}}"],
  ["pandora", "2026-07-05", 347, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-07-05", 4300, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-06", 4300, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-08", 4400, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-09", 4400, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-10", 4400, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-07-11", 8473, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":8473,\"period\":\"ltd\"}}"],
  ["spotify", "2026-07-11", 61541, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["amazon", "2026-07-12", null, "passive", "{\"period\":\"last_7_days\",\"signals\":{}}"],
  ["pandora", "2026-07-12", 349, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-07-12", 4400, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-13", 4400, "api", "{\"source\":\"scraped\"}"],
  ["spotify", "2026-07-14", 61791, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["amazon", "2026-07-15", null, "passive", "{\"period\":\"last_7_days\",\"signals\":{}}"],
  ["pandora", "2026-07-15", 350, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-07-15", 4400, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-16", 4500, "api", "{\"source\":\"scraped\"}"],
  ["spotify", "2026-07-18", 62222, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["amazon", "2026-07-19", null, "passive", "{\"period\":\"last_7_days\",\"signals\":{}}"],
  ["pandora", "2026-07-19", 350, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-07-20", 4500, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-22", 4500, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-07-25", 9320, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":9320,\"period\":\"ltd\"}}"],
  ["pandora", "2026-07-26", 352, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["spotify", "2026-07-26", 63029, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-07-27", 4600, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-28", 4600, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-07-30", 4600, "api", "{\"source\":\"scraped\"}"],
  ["spotify", "2026-08-01", 63542, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["pandora", "2026-08-02", 352, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-08-03", 4700, "api", "{\"source\":\"scraped\"}"],
  ["spotify", "2026-08-04", 63811, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["pandora", "2026-08-05", 352, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-08-05", 4700, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-08-06", 4700, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-08-16", null, "passive", "{\"period\":\"l28\",\"signals\":{\"plays\":6439,\"period\":\"ytd\"}}"],
  ["amazon", "2026-08-17", 1714, "passive", "{\"period\":\"last_7_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["pandora", "2026-08-17", 355, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["spotify", "2026-08-17", 65225, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-08-18", 4900, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-08-22", 10400, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":474,\"period\":\"l28\"}}"],
  ["amazon", "2026-08-23", 1727, "passive", "{\"period\":\"last_7_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["pandora", "2026-08-23", 356, "passive", "{\"period\":\"l365\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["spotify", "2026-08-23", 65857, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-08-24", 4900, "api", "{\"source\":\"scraped\"}"],
  ["youtubemusic", "2026-08-25", 4900, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-08-29", 10509, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":455,\"period\":\"l28\"}}"],
  ["amazon", "2026-08-30", 1747, "passive", "{\"period\":\"last_7_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["pandora", "2026-08-30", 356, "passive", "{\"period\":\"l365\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["spotify", "2026-08-30", 66662, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-08-31", 5000, "api", "{\"source\":\"scraped\"}"],
  ["pandora", "2026-09-05", 356, "passive", "{\"period\":\"l365\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["applemusic", "2026-09-06", 10734, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":548,\"period\":\"l28\"}}"],
  ["spotify", "2026-09-06", 67392, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["amazon", "2026-09-07", 1774, "passive", "{\"period\":\"last_7_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["pandora", "2026-09-07", 356, "passive", "{\"period\":\"l365\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-09-08", 5200, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-09-12", 9693, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":9693,\"period\":\"ltd\"}}"],
  ["spotify", "2026-09-12", 67939, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["amazon", "2026-09-13", 1783, "passive", "{\"period\":\"last_7_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["pandora", "2026-09-13", 356, "passive", "{\"period\":\"l365\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-09-14", 5300, "api", "{\"source\":\"scraped\"}"],
  ["applemusic", "2026-09-19", 9927, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":9927,\"period\":\"ltd\"}}"],
  ["amazon", "2026-09-20", 1805, "passive", "{\"period\":\"last_7_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["pandora", "2026-09-20", 357, "passive", "{\"period\":\"l365\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["spotify", "2026-09-20", 69263, "passive", "{\"period\":\"last_28_days\",\"streamsBasis\":\"lifetime\",\"signals\":{}}"],
  ["youtubemusic", "2026-09-21", 5600, "api", "{\"source\":\"scraped\"}"],
];

// Delia Marsh · Apple Music lifetime readings for three songs (every row with a
// reading). August runs HIGH; from Sep 12 Apple reads lower and stays there.
const DELIA_APPLE = {
  "Ashen Bell": [
    ["2026-06-24", 576, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":576,\"period\":\"ltd\"}}"],
    ["2026-08-16", 599, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":599,\"period\":\"ltd\"}}"],
    ["2026-08-29", 600, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":600,\"period\":\"ltd\"}}"],
    ["2026-09-12", 573, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":1,\"period\":\"l28\"}}"],
    ["2026-09-19", 574, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":574,\"period\":\"ltd\"}}"],
  ],
  "Alder Lane Song": [
    ["2026-06-24", 502, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":502,\"period\":\"ltd\"}}"],
    ["2026-08-16", 537, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":537,\"period\":\"ltd\"}}"],
    ["2026-08-29", 539, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":539,\"period\":\"ltd\"}}"],
    ["2026-09-12", 503, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":3,\"period\":\"l28\"}}"],
    ["2026-09-19", 503, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":503,\"period\":\"ltd\"}}"],
  ],
  "Back In the Harbor (Live)": [
    ["2026-06-24", 5933, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":5933,\"period\":\"ltd\"}}"],
    ["2026-08-16", 6524, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":6524,\"period\":\"ltd\"}}"],
    ["2026-08-29", 6553, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":6553,\"period\":\"ltd\"}}"],
    ["2026-09-12", 6070, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":75,\"period\":\"l28\"}}"],
    ["2026-09-19", 6094, "passive", "{\"period\":\"l28\",\"streamsBasis\":\"lifetime\",\"signals\":{\"plays\":6094,\"period\":\"ltd\"}}"],
  ],
};

// Delia Marsh · The Quiet Acres (manual album, 12 member songs in track
// order). Member readings May 31 – Jul 1: Spotify May 31 + Jun 24; YouTube
// Music as each track was first captured (Jun 2, Jun 12, Jun 13, then flat);
// Apple from Jun 24. [memberIndex, platform, day, streams].
const BONES_MEMBERS = ["Release and Be Still", "The Slow Goodbye", "I've Got a Good Reason", "Let It Ring", "This Tide", "I Want You Near", "Solidify", "The Quiet Acres", "When Luck Is at the Wheel", "Gilded Hour", "Gates of Arden", "Mirador"];
const BONES_ROWS = [
  [0, "spotify", "2026-05-31", 1497647], [0, "youtubemusic", "2026-06-02", 16000], [0, "youtubemusic", "2026-06-13", 16000], [0, "youtubemusic", "2026-06-20", 16000], [0, "applemusic", "2026-06-24", 7316], [0, "spotify", "2026-06-24", 1510987], [0, "youtubemusic", "2026-06-24", 16000], [0, "youtubemusic", "2026-07-01", 16000],
  [1, "spotify", "2026-05-31", 85349], [1, "youtubemusic", "2026-06-12", 34000], [1, "youtubemusic", "2026-06-13", 34000], [1, "youtubemusic", "2026-06-20", 34000], [1, "applemusic", "2026-06-24", 7560], [1, "spotify", "2026-06-24", 86295], [1, "youtubemusic", "2026-06-24", 34000], [1, "youtubemusic", "2026-07-01", 34000],
  [2, "spotify", "2026-05-31", 41455], [2, "youtubemusic", "2026-06-13", 4100], [2, "youtubemusic", "2026-06-20", 4100], [2, "applemusic", "2026-06-24", 4336], [2, "spotify", "2026-06-24", 41655], [2, "youtubemusic", "2026-06-24", 4100], [2, "youtubemusic", "2026-07-01", 4100],
  [3, "spotify", "2026-05-31", 32870], [3, "youtubemusic", "2026-06-13", 8000], [3, "youtubemusic", "2026-06-20", 8000], [3, "applemusic", "2026-06-24", 5858], [3, "spotify", "2026-06-24", 32988], [3, "youtubemusic", "2026-06-24", 8000], [3, "youtubemusic", "2026-07-01", 8000],
  [4, "spotify", "2026-05-31", 27994], [4, "youtubemusic", "2026-06-13", 3300], [4, "youtubemusic", "2026-06-20", 3300], [4, "applemusic", "2026-06-24", 3031], [4, "spotify", "2026-06-24", 28080], [4, "youtubemusic", "2026-06-24", 3300], [4, "youtubemusic", "2026-07-01", 3300],
  [5, "spotify", "2026-05-31", 20050], [5, "youtubemusic", "2026-06-13", 2200], [5, "youtubemusic", "2026-06-20", 2200], [5, "applemusic", "2026-06-24", 2998], [5, "spotify", "2026-06-24", 20091], [5, "youtubemusic", "2026-06-24", 2200], [5, "youtubemusic", "2026-07-01", 2200],
  [6, "spotify", "2026-05-31", 18041], [6, "youtubemusic", "2026-06-13", 2000], [6, "youtubemusic", "2026-06-20", 2000], [6, "applemusic", "2026-06-24", 2718], [6, "spotify", "2026-06-24", 18074], [6, "youtubemusic", "2026-06-24", 2000], [6, "youtubemusic", "2026-07-01", 2000],
  [7, "spotify", "2026-05-31", 16437], [7, "youtubemusic", "2026-06-13", 3600], [7, "youtubemusic", "2026-06-20", 3600], [7, "applemusic", "2026-06-24", 2595], [7, "spotify", "2026-06-24", 16482], [7, "youtubemusic", "2026-06-24", 3600], [7, "youtubemusic", "2026-07-01", 3600],
  [8, "spotify", "2026-05-31", 15298], [8, "youtubemusic", "2026-06-13", 2200], [8, "youtubemusic", "2026-06-20", 2200], [8, "applemusic", "2026-06-24", 2706], [8, "spotify", "2026-06-24", 15362], [8, "youtubemusic", "2026-06-24", 2200], [8, "youtubemusic", "2026-07-01", 2200],
  [9, "spotify", "2026-05-31", 12727], [9, "youtubemusic", "2026-06-13", 2000], [9, "youtubemusic", "2026-06-20", 2000], [9, "applemusic", "2026-06-24", 2494], [9, "spotify", "2026-06-24", 12766], [9, "youtubemusic", "2026-06-24", 2000], [9, "youtubemusic", "2026-07-01", 2000],
  [10, "spotify", "2026-05-31", 10360], [10, "youtubemusic", "2026-06-13", 1700], [10, "youtubemusic", "2026-06-20", 1700], [10, "applemusic", "2026-06-24", 2230], [10, "spotify", "2026-06-24", 10388], [10, "youtubemusic", "2026-06-24", 1700], [10, "youtubemusic", "2026-07-01", 1700],
  [11, "spotify", "2026-05-31", 8712], [11, "youtubemusic", "2026-06-13", 3800], [11, "youtubemusic", "2026-06-20", 3800], [11, "applemusic", "2026-06-24", 1883], [11, "spotify", "2026-06-24", 8725], [11, "youtubemusic", "2026-06-24", 3800], [11, "youtubemusic", "2026-07-01", 3800],
];


// ── helpers ─────────────────────────────────────────────────────────────────

// Raw keys (youtube video ≠ youtubemusic) for the pure definition.
function coolerRawPoints() {
  return COOLER_ROWS.map(([platform_key, captured_at, streams, source, payload_json]) =>
    ({ platform_key, captured_at, streams, source, payload_json }))
    .sort((a, b) => (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0));
}

function coolerPoints() {
  return _aliasMetricPlatformKeys(COOLER_ROWS.map(([platform_key, captured_at, streams, source, payload_json]) =>
    ({ platform_key, captured_at, streams, source, payload_json })))
    .sort((a, b) => (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0));
}

function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(id, name, NOW, NOW);
}
function seedRelease(db, id, accountId, title) {
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
              VALUES (?, ?, ?, 'single', NULL, ?, '{}', ?, ?)`).run(id, accountId, title, `title:${id}`, NOW, NOW);
}
function seedPoint(db, releaseId, platformKey, capturedAt, streams, source, payloadJson) {
  db.prepare(`INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
              VALUES (?, ?, ?, ?, ?, ?)`).run(releaseId, platformKey, capturedAt, streams, source || 'imported', payloadJson || '{}');
}

function seedCooler(db) {
  seedAccount(db, MAX, 'Elias Thorne');
  seedRelease(db, COOLER, MAX, 'Paper Lanterns');
  for (const [pk, at, s, src, pj] of COOLER_ROWS) seedPoint(db, COOLER, pk, at, s, src, pj);
}

// ── the pure definition ─────────────────────────────────────────────────────

test('Paper Lanterns: every platform ends on its OWN newest reading; dead SoundCloud and YouTube video are flagged stale, never summed', () => {
  const pts = ws.normalizeCumulativeStreams(coolerRawPoints());
  const w = ws.weeklyStreamsChange(ws.lanesFromPoints(pts), { endDay: '2026-09-21' });
  assert.equal(w.abs, undefined, 'no cross-platform sum (was +1,881)');
  const per = Object.fromEntries(w.perPlatform.filter((p) => !p.stale).map((p) => [p.platform, [p.fromDate, p.toDate, p.gain, p.spanDays, p.dataThrough]]));
  assert.deepEqual(per, {
    spotify: ['2026-09-12', '2026-09-20', 1324, 8, '2026-09-20'],
    // D14 (fix wave A1): YouTube Music rounds its counts, so it has no weekly change at the source.
    youtubemusic: [null, null, null, null, '2026-09-21'],
    applemusic: ['2026-09-12', '2026-09-19', 234, 7, '2026-09-19'],
    amazon: ['2026-09-13', '2026-09-20', 22, 7, '2026-09-20'],
    pandora: ['2026-09-13', '2026-09-20', 1, 7, '2026-09-20'],
  });
  // Its own pair still ends on ITS newest reading (lane level, not stated as a gain).
  const ytmLane = ws.platformWeek(w, 'youtubemusic').lanes[0];
  assert.deepEqual([ytmLane.priorDay, ytmLane.latestDay, ytmLane.gain, ytmLane.spanDays], ['2026-09-14', '2026-09-21', 300, 7]);
  assert.equal(ws.platformWeek(w, 'youtubemusic').noGainReason, 'rounded-counts');
  assert.equal(ws.platformWeek(w, 'spotify').perWeek, 1158.5, '+1,324 over 8 days ≈ 1,158.5 per 7 days');
  assert.deepEqual(w.notCaptured, [
    { platform: 'soundcloud', lastCapture: '2026-05-25' },
    { platform: 'youtube', lastCapture: '2026-05-25' },
  ]);
  assert.equal(ws.platformWeek(w, 'soundcloud').stale, true);
  // Rule 4: the combined headline is the sum of the fresh platforms' own
  // gains (each over its own window), stale and rounded ones named.
  // r19-a (D14): YouTube Music rounds its counts, so its +300 is left out.
  assert.equal(w.combined.gain, 1324 + 234 + 22 + 1);
  assert.deepEqual(w.combined.coverage, { n: 4, of: 7 });
  assert.deepEqual(w.combined.spanRange, { min: 7, max: 8 });
  assert.equal(w.combined.everySpanIsWindow, false, 'never "this week" when a span is 8 days');
  assert.deepEqual(w.combined.excludedPlatforms.map((x) => [x.platform, x.reason]).sort(),
    [['soundcloud', 'not-read-recently'], ['youtube', 'not-read-recently'], ['youtubemusic', 'rounded-counts']]);
  assert.equal(w.combined.breakdown.filter((b) => b.included).reduce((a, b) => a + b.gain, 0), w.combined.gain);
});

test('Apple: a restated lifetime starts a new basis — the latest reading wins and the earlier, higher one is disclosed', () => {
  const pts = ws.normalizeCumulativeStreams(coolerPoints());
  const apple = pts.filter((p) => p.platform_key === 'applemusic' && p.streams != null);
  const last = apple[apple.length - 1];
  assert.equal(last.streams, 9927, 'lifetime = the latest capture, not the old 10,734 maximum');
  const sep12 = apple.find((p) => p.captured_at === '2026-09-12');
  assert.equal(sep12.streams, 9693);
  assert.deepEqual(sep12.basisChange, { reason: 'restated', previous: 10734, previousAt: '2026-09-06' });
  assert.equal(sep12.basisSeg, last.basisSeg, 'Sep 12 and Sep 19 are one basis, so the +234 is measured');
  // The l28-tagged rows (Aug 22 – Sep 6) can never hold the lifetime figure.
  const max = Math.max(...apple.map((p) => p.streams));
  assert.equal(max, 10734);
  assert.notEqual(last.streams, max);
  // Jun 9's imported 797 is a bad reading inside 7,760 → 8,123: clamped, not a restatement.
  const jun9 = apple.find((p) => p.captured_at === '2026-06-09');
  assert.equal(jun9.streams, 7760);
  assert.equal(jun9.clampedFrom, 797);
  assert.equal(jun9.basisChange, undefined);
  // A source switch (workbook backfill → CSV import → passive) is a basis break too.
  const reasons = apple.filter((p) => p.basisChange).map((p) => [p.captured_at, p.basisChange.reason]);
  assert.deepEqual(reasons, [['2026-06-01', 'source'], ['2026-06-17', 'source'], ['2026-09-12', 'restated']]);
});

test('non-Apple platforms keep the running-max clamp exactly as before', () => {
  const rows = [
    { platform_key: 'spotify', captured_at: '2026-09-01', streams: 100 },
    { platform_key: 'spotify', captured_at: '2026-09-08', streams: 90 },
  ];
  const out = ws.normalizeCumulativeStreams(rows);
  assert.equal(out[1].streams, 100);
  assert.equal(out[1].basisSeg, undefined);
});

test('Delia: Apple restated Sep 12 — change is measured Sep 12→19 on the new basis, not frozen at 0', () => {
  const lanes = [];
  let latestSum = 0;
  let maxSum = 0;
  for (const [title, rows] of Object.entries(DELIA_APPLE)) {
    const pts = ws.normalizeCumulativeStreams(rows.map(([captured_at, streams, source, payload_json]) =>
      ({ platform_key: 'applemusic', captured_at, streams, source, payload_json })));
    lanes.push(...ws.lanesFromPoints(pts, title));
    latestSum += pts[pts.length - 1].streams;
    maxSum += Math.max(...rows.map((r) => r[1]));
  }
  assert.equal(latestSum, 574 + 503 + 6094, 'lifetime = latest readings (7,171)');
  assert.equal(maxSum, 600 + 539 + 6553, 'the old keep-the-max figure (7,692) is not what we report');
  const w = ws.weeklyStreamsChange(lanes, { endDay: '2026-09-24' });
  const am = ws.platformWeek(w, 'applemusic');
  assert.equal(am.gain, 25, 'Ashen Bell +1, Alder Lane Song +0, Back In the Harbor +24');
  assert.equal(am.fromDate, '2026-09-12');
  assert.equal(am.toDate, '2026-09-19');
  assert.equal(am.lifetime, 7171);
});

test('The Quiet Acres: a track or service joining the capture set is a marker, never a week of streams', () => {
  const lanes = [];
  for (let i = 0; i < BONES_MEMBERS.length; i++) {
    const pts = _aliasMetricPlatformKeys(BONES_ROWS.filter((r) => r[0] === i)
      .map(([, platform_key, captured_at, streams]) => ({ platform_key, captured_at, streams })));
    lanes.push(...ws.lanesFromPoints(ws.normalizeCumulativeStreams(pts), BONES_MEMBERS[i]));
  }
  // The fixture reproduces the defect: the album's YouTube sum jumps 16,000 →
  // 82,900 across Jun 2–13 purely as tracks are first captured.
  const ytSum = (day) => BONES_ROWS.filter((r) => r[1] === 'youtubemusic' && r[2] === day).reduce((a, r) => a + r[3], 0);
  assert.equal(ytSum('2026-06-02'), 16000);
  assert.equal(ytSum('2026-06-13'), 82900);

  const spotifyLikeForLike = 1801893 - 1786940; // May 31 → Jun 24, the only real movement
  for (const grid of ['artist', 'platform']) {
    const hist = ws.weeklyGainHistory(lanes, { endDay: '2026-07-01', grid });
    const totals = {};
    let combinedTotal = 0;
    for (const row of hist.values()) {
      assert.equal(row.gain, undefined, 'no bare row gain: the row sum is combined.gain');
      for (const p of row.perPlatform) totals[p.platform] = (totals[p.platform] || 0) + p.gain;
      combinedTotal += row.combined.gain || 0;
    }
    assert.deepEqual(totals, { spotify: spotifyLikeForLike, youtubemusic: 0 }, `${grid}: YouTube and Apple joins add nothing; flat YouTube adds 0`);
    // Artist grid: the combined ledger adds up. Platform grid: Spotify's own
    // grid ends Jun 24, a full week before YouTube's Jul 1, so it is stale
    // there and named 'not-read-recently' instead of summed (as the headline).
    if (grid === 'artist') assert.equal(combinedTotal, spotifyLikeForLike, 'the combined ledger adds up to the members\' like-for-like gain');
    else assert.ok(hist.get(0).combined.excludedPlatforms.some((x) => x.platform === 'spotify' && x.reason === 'not-read-recently'));
    // Jun 10–17 (bucket 2 on both grids — YouTube's own grid also ends Jul 1):
    // the 11 YouTube tracks joining are markers; the one track already read on
    // Jun 2 measured a real 0.
    const b2 = hist.get(2);
    const yt2 = b2.perPlatform.find((p) => p.platform === 'youtubemusic');
    // D14 (fix wave A1): the rounded service states no gain at all (was a real 0;
    // was ~66,900 when joins were differenced as growth) and names why.
    assert.equal(yt2.gain, null, 'never ~66,900 from joins; a rounded service has no weekly change');
    assert.equal(yt2.noGainReason, 'rounded-counts');
    assert.deepEqual([yt2.windowStart, yt2.windowEnd], ['2026-06-10', '2026-06-17']);
    assert.equal(b2.joined.filter((j) => j.platform === 'youtubemusic').length, 11);
  }
  // Artist grid (the ledger default): Spotify and Apple read Jun 24 land in
  // the week Jun 17–24 (bucket 1), the row the Sheets tab labels "Jun 24".
  const art = ws.weeklyGainHistory(lanes, { endDay: '2026-07-01' });
  assert.deepEqual([art.get(1).grid, art.get(1).windowStart, art.get(1).windowEnd], ['artist', '2026-06-17', '2026-06-24']);
  const sp1 = art.get(1).perPlatform.find((p) => p.platform === 'spotify');
  assert.equal(sp1.gain, spotifyLikeForLike);
  assert.equal(sp1.fromDate, '2026-05-31', 'the gain discloses the span it covers');
  assert.equal(sp1.spanDays, 24);
  assert.equal(art.get(1).joined.filter((j) => j.platform === 'applemusic').length, 12);
  // Platform grid: Spotify and Apple end on Jun 24 (their own newest reading): bucket 0.
  const own = ws.weeklyGainHistory(lanes, { endDay: '2026-07-01', grid: 'platform' });
  const sp0 = own.get(0).perPlatform.find((p) => p.platform === 'spotify');
  assert.equal(sp0.gain, spotifyLikeForLike);
  assert.equal(sp0.fromDate, '2026-05-31');
  assert.equal(own.get(0).windowEnd, null, 'a platform-grid row has no single calendar week');
  assert.equal(own.get(0).joined.filter((j) => j.platform === 'applemusic').length, 12);
  // The history is a ledger and credits the 24-day step (weeks = 3); the
  // headline does not call a 24-day step "went up" (> 3 × 7 days): it names
  // the lane prior-too-old instead (numbers-17 U1 r2).
  const w = ws.weeklyStreamsChange(lanes, { endDay: '2026-07-01' });
  const spw = ws.platformWeek(w, 'spotify');
  assert.equal(spw.gain, null);
  assert.equal(spw.noGainReason, 'prior-too-old');
  assert.equal(w.priorTooOld.filter((m) => m.platform === 'spotify').length, 12);
  assert.ok(w.priorTooOld.every((m) => m.platform !== 'spotify' || (m.spanDays === 24 && m.priorDate === '2026-05-31')));
  assert.equal(ws.platformWeek(w, 'applemusic').gain, null, 'Apple only joined');
  assert.deepEqual(spw.tracks, { read: 12, fresh: 12, measured: 0, total: 12 });
});

test('absent is not 0: no contributing lane → abs null, empty perPlatform', () => {
  const w = ws.weeklyStreamsChange([], {});
  assert.equal(w.lifetimeTotal, null);
  assert.deepEqual(w.perPlatform, []);
  const only = ws.weeklyStreamsChange(ws.lanesFromPoints([
    { platform_key: 'spotify', captured_at: '2026-09-20', streams: 500 },
  ]), { endDay: '2026-09-21' });
  const sp = ws.platformWeek(only, 'spotify');
  assert.equal(sp.gain, null, 'a lane with no earlier reading is baseline, not growth');
  assert.equal(sp.lifetime, 500, 'its lifetime is still the headline');
  assert.deepEqual(only.joined.map((j) => [j.platform, j.date, j.baseline]), [['spotify', '2026-09-20', 500]]);
});

// ── the read model on real rows ─────────────────────────────────────────────

test('read model · Paper Lanterns: badge, Today anchor, header, service table and history agree (+1,581 · Sep 12–20)', () => {
  const db = freshDb();
  seedCooler(db);
  const disco = loadDiscography(MAX);
  const rel = disco.releases.find((r) => r.id === COOLER);
  assert.equal(rel.combinedGain.gain, 1581, 'was +1,647, then +1,881 before YouTube Music was left out (r19-a)');
  assert.equal(rel.combinedGain.fromDate, '2026-09-12', 'was 2026-05-25 (dead SoundCloud)');
  assert.equal(rel.combinedGain.toDate, '2026-09-20', 'was 2026-09-21 (YouTube Music, now left out: r19-a)');
  // numbers-17 U2: the combined figure is the sum of the per-platform rows.
  const relRows = rel.lifetimeByPlatform.filter((p) => p.gain != null);
  assert.equal(relRows.reduce((a, p) => a + p.gain, 0), rel.combinedGain.gain);
  assert.deepEqual(rel.weekly.notCaptured, [{ platform: 'soundcloud', lastCapture: '2026-05-25' }]);
  const apple = rel.platformTotals.find((p) => p.platformKey === 'applemusic');
  assert.equal(apple.total, 9927, 'was 10,734 (kept maximum)');
  assert.deepEqual(apple.basisChange, { reason: 'restated', date: '2026-09-12', previous: 10734, previousDate: '2026-09-06' });

  const card = disco.summary.find((s) => s.label === 'Catalog streams');
  assert.equal(card.delta, 1581);
  assert.equal(card.anchorDate, '2026-09-12');
  assert.equal(card.latestCaptureDate, '2026-09-20', 'was 2026-09-21 (YouTube Music, now left out: r19-a)');
  // numbers-17 U2: five services in the combined gain; SoundCloud (last read
  // May 25) is named as left out, never a +0.
  // r19-a (D14): YouTube Music rounds its counts, so it is named as left out too.
  assert.deepEqual(card.combinedGain.includedPlatforms.slice().sort(), ['amazon', 'applemusic', 'pandora', 'spotify']);
  assert.deepEqual(card.combinedGain.excludedPlatforms.map((x) => [x.platform, x.reason]).sort(),
    [['soundcloud', 'not-read-recently'], ['youtubemusic', 'rounded-counts']]);
  assert.deepEqual(card.combinedGain.coverage, { n: 4, of: 6 });

  const detail = loadReleaseDetail(MAX, COOLER);
  assert.equal(detail.total.week, 1581);
  assert.equal(detail.history[0].delta, detail.total.week, 'newest history row = the header figure');
  assert.equal(detail.history[0].fromDate, '2026-09-12');
  const table = Object.fromEntries(detail.table.map((r) => [r.platformKey, r]));
  assert.equal(table.applemusic.total, 9927);
  assert.equal(table.applemusic.week, 234, 'was 0 (clamped)');
  assert.equal(table.spotify.week, 1324);
  assert.equal(table.soundcloud.week, null, 'not captured this week — not +0');
  assert.deepEqual(table.soundcloud.weekStatus, { kind: 'notCaptured', date: '2026-05-25' });
  const sumTable = detail.table.reduce((a, r) => a + (r.week || 0), 0);
  assert.equal(sumTable, detail.total.week, 'service rows add up to the header');
  closeDatabase();
});

test('read model · Delia Apple: lifetime is the latest reading and the weekly change is measured (+25), trends too', () => {
  const db = freshDb();
  seedAccount(db, DELIA, 'Delia Marsh');
  const ids = {};
  Object.keys(DELIA_APPLE).forEach((title, i) => {
    const id = `delia-apple-${i}`;
    ids[title] = id;
    seedRelease(db, id, DELIA, title);
    for (const [at, s, src, pj] of DELIA_APPLE[title]) seedPoint(db, id, 'applemusic', at, s, src, pj);
  });
  const disco = loadDiscography(DELIA);
  const card = disco.summary.find((s) => s.label === 'Catalog streams');
  assert.equal(card.value, 7171, 'latest readings, not the 7,692 kept maximum');
  assert.equal(card.delta, 25, 'was 0 (Apple frozen under the old maximum)');
  const ap = card.weekly.perPlatform.map((p) => ({ platform: p.platform, fromDate: p.fromDate, toDate: p.toDate, gain: p.gain, lifetime: p.lifetime, priorLifetime: p.priorLifetime }));
  assert.deepEqual(ap, [
    { platform: 'applemusic', fromDate: '2026-09-12', toDate: '2026-09-19', gain: 25, lifetime: 7171, priorLifetime: 7146 },
  ]);
  assert.deepEqual(card.lifetimeByPlatform.map((p) => [p.platform, p.lifetime, p.gain, p.spanDays, p.hasPrior]), [['applemusic', 7171, 25, 7, true]]);
  const trends = loadStreamsByService(DELIA);
  const apple = trends.platforms.find((p) => p.platformKey === 'applemusic');
  assert.equal(apple.currentValue, 7171);
  assert.equal(apple.points[apple.points.length - 1].value, 7171);
  assert.deepEqual(apple.basisChanged.map((b) => [b.releaseId, b.date]).sort(), [
    [ids['Ashen Bell'], '2026-09-12'],
    [ids['Alder Lane Song'], '2026-09-12'],
    [ids['Back In the Harbor (Live)'], '2026-09-12'],
  ]);
  closeDatabase();
});

test('read model · The Quiet Acres album: joins are markers, the chart lifts the pen until every track is in, no fabricated week', () => {
  const db = freshDb();
  seedAccount(db, DELIA, 'Delia Marsh');
  const memberIds = BONES_MEMBERS.map((title, i) => {
    const id = `bones-member-${String(i).padStart(2, '0')}`;
    seedRelease(db, id, DELIA, title);
    return id;
  });
  for (const [i, pk, day, s] of BONES_ROWS) seedPoint(db, memberIds[i], pk, day, s, 'passive', '{}');
  const g = createReleaseGroup({ accountId: DELIA, title: 'The Quiet Acres', releaseType: 'album', memberReleaseIds: memberIds });

  const detail = loadReleaseDetail(DELIA, g.id);
  const x = detail.chart.xLabels.map((c) => String(c).slice(0, 10));
  const yt = detail.chart.series.find((s) => s.platformKey === 'youtubemusic');
  const am = detail.chart.series.find((s) => s.platformKey === 'applemusic');
  const at = (series, day) => series.points[x.indexOf(day)];
  assert.equal(at(yt, '2026-06-02'), null, 'a 1-of-12 partial sum is not the album YouTube total');
  assert.equal(at(yt, '2026-06-12'), null);
  assert.equal(at(yt, '2026-06-13'), 82900, 'line starts once every track is in');
  assert.equal(at(am, '2026-06-20'), null, 'no leading 0 before Apple was captured');
  assert.equal(at(am, '2026-06-24'), 45725);
  assert.ok(detail.chart.joined.some((j) => j.date === '2026-06-13' && j.platformKey === 'youtubemusic' && j.members === 10));

  const spotifyLikeForLike = 1801893 - 1786940;
  for (const h of detail.history) {
    if (h.delta != null) assert.ok(h.delta <= spotifyLikeForLike, `history week ${h.week} gain ${h.delta} ≤ like-for-like`);
  }
  assert.equal(detail.history[0].delta, detail.total.week, 'newest history row = the header figure');

  const disco = loadDiscography(DELIA);
  const row = disco.releases.find((r) => r.id === g.id);
  assert.equal(row.total, 1801893 + 82900 + 45725);
  assert.equal(row.spark.length, 2, 'album spark starts once every member lane entered (Jun 24): Jun 24, Jul 1');
  assert.equal(row.combinedGain.gain, detail.total.week, 'catalog row and release page agree');
  closeDatabase();
});

// ── fix round (2026-09-25 optimize-16 w0): Apple verdicts are final, history
// rows state their coverage ────────────────────────────────────────────────

// Elias Thorne · Apple Music lifetime readings, every song, on the days that
// decide the two artist-wide Apple events in the clone DB (2026-09-24):
//   • Jun 9: every imported reading fell ~95% and Jun 17 was back above the
//     old level (a bad import, not a restatement);
//   • Sep 12: 10 of 11 songs dropped and stayed down on Sep 19 (Apple's
//     restatement). 'September (feat. Ava Lindqvist)' 519 → 462 → 521 is part
//     of it even though its own Sep 19 reading passed the old 519.
// [title, Jun 1, Jun 9, Jun 17, Sep 6, Sep 12, Sep 19] (null = no reading).
const MAX_APPLE = [
  ['Watch the Clock', 1463, 76, 1521, 2318, 1713, 1743],
  ['September (feat. Ava Lindqvist)', 167, 137, 225, 519, 462, 521],
  ['Rooms I Outgrew', 4573, 121, 4663, 7116, 5007, 5061],
  ['Middle of Nowhere', 3229, 206, 3369, 4475, 3997, 4077],
  ['Marlow', 4140, 246, 4259, 5791, 4681, 4718],
  ['The Daydreamer', 1671, 70, 1716, 2742, 1913, 1958],
  ['Pantomime', 2708, 126, 2774, 4007, 3034, 3062],
  ['Paper Lanterns', 7760, 797, 8123, 10734, 9693, 9927],
  ['Blue Fields', null, null, null, 0, 0, 0],
  ['Amber Signal', 2018, 112, 2074, 2838, 2354, 2381],
  ['Come Around Again', 823, 124, 879, 1482, 1251, 1321],
];
const MAX_APPLE_DAYS = ['2026-06-01', '2026-06-09', '2026-06-17', '2026-09-06', '2026-09-12', '2026-09-19'];
const IMPORTED_PJ = '{"source":"imported"}';
const PASSIVE_PJ = '{"period":"l28","streamsBasis":"lifetime"}';
function maxApplePoints(releaseIdOf) {
  const out = [];
  MAX_APPLE.forEach(([title, ...vals], i) => {
    vals.forEach((s, d) => {
      if (s == null) return;
      const imported = d < 2;
      out.push({
        release_id: releaseIdOf(title, i), platform_key: 'applemusic', captured_at: MAX_APPLE_DAYS[d], streams: s,
        source: imported ? 'imported' : 'passive', payload_json: imported ? IMPORTED_PJ : PASSIVE_PJ,
      });
    });
  });
  return out;
}

test('Apple verdicts are artist-wide and final: Elias Jun 9 is a bad import, Sep 12 is a restatement', () => {
  const pts = maxApplePoints((t, i) => `max-${i}`);
  const v = ws.appleDropVerdicts(pts);
  assert.equal(v.get('2026-06-09'), 'bad', '10/10 lanes fell ~95% and Jun 17 was back above the old level');
  assert.equal(v.get('2026-09-12'), 'restated', '10/11 lanes dropped; 9 stayed down on Sep 19');
  assert.equal(v.has('2026-09-19'), false, 'no drop on Sep 19 against the restated basis');

  // 'September': its own Sep 19 (521) passed the old 519, yet it is part of the
  // Sep 12 restatement, so its week is +59 on the new basis — not +2 under a
  // kept maximum (the verifier's finding: {total:521, week:2}).
  const sept = pts.filter((p) => p.release_id === 'max-1');
  const norm = ws.normalizeCumulativeStreams(sept, { appleVerdicts: v });
  const sep12 = norm.find((p) => p.captured_at === '2026-09-12');
  assert.equal(sep12.streams, 462);
  assert.deepEqual(sep12.basisChange, { reason: 'restated', previous: 519, previousAt: '2026-09-06' });
  const w = ws.weeklyStreamsChange(ws.lanesFromPoints(norm), { endDay: '2026-09-19' });
  assert.equal(ws.platformWeek(w, 'applemusic').gain, 59);
  // Jun 9's 137 is a clamped bad reading (the next capture recovered).
  assert.equal(norm.find((p) => p.captured_at === '2026-06-09').clampedFrom, 137);

  // The catalog: Apple +664 over Sep 12–19 (was +607 with 'September' clamped).
  const lanes = [];
  for (let i = 0; i < MAX_APPLE.length; i++) {
    lanes.push(...ws.lanesFromPoints(ws.normalizeCumulativeStreams(pts.filter((p) => p.release_id === `max-${i}`), { appleVerdicts: v }), `max-${i}`));
  }
  const cat = ws.weeklyStreamsChange(lanes, { endDay: '2026-09-19' });
  assert.equal(ws.platformWeek(cat, 'applemusic').gain, 664);
  assert.equal(ws.platformWeek(cat, 'applemusic').fromDate, '2026-09-12');
  assert.deepEqual(ws.platformWeek(cat, 'applemusic').tracks, { read: 11, fresh: 11, measured: 11, total: 11 });
});

test('Paper Lanterns: once the new basis overtakes the old 10,734 peak, nothing is reclassified (Apple never freezes again)', () => {
  const sep19 = COOLER_ROWS.find((r) => r[0] === 'applemusic' && r[1] === '2026-09-19');
  const grown = coolerPoints().concat([
    { platform_key: 'applemusic', captured_at: '2026-09-26', streams: 10200, source: sep19[3], payload_json: sep19[4] },
    { platform_key: 'applemusic', captured_at: '2026-10-03', streams: 10800, source: sep19[3], payload_json: sep19[4] },
  ]);
  const norm = ws.normalizeCumulativeStreams(grown).filter((p) => p.platform_key === 'applemusic' && p.streams != null);
  const byDay = Object.fromEntries(norm.map((p) => [p.captured_at, p]));
  for (const d of ['2026-09-12', '2026-09-19', '2026-09-26', '2026-10-03']) {
    assert.equal(byDay[d].clampedFrom, undefined, `${d} is a real reading, not clamped to 10,734`);
  }
  assert.equal(byDay['2026-09-12'].basisChange.reason, 'restated', 'the Sep 12 verdict survives later growth');
  assert.equal(byDay['2026-10-03'].streams, 10800);
  const apple = ws.lanesFromPoints(norm);
  const hist = ws.weeklyGainHistory(apple, { endDay: '2026-10-03' });
  const appleAbs = (b) => hist.get(b).perPlatform.find((p) => p.platform === 'applemusic').gain;
  assert.equal(appleAbs(2), 234, 'Sep 12 → 19');
  assert.equal(appleAbs(1), 273, 'Sep 19 → 26 (was 0 under the re-clamp)');
  assert.equal(appleAbs(0), 600, 'Sep 26 → Oct 3 (was +66)');
  assert.equal(ws.platformWeek(ws.weeklyStreamsChange(apple, { endDay: '2026-10-03' }), 'applemusic').gain, 600);
});

test('a lone low LATEST Apple reading is unconfirmed: lifetime held, weekly names it, the next capture decides once', () => {
  const sep19 = COOLER_ROWS.find((r) => r[0] === 'applemusic' && r[1] === '2026-09-19');
  const read = (at, s) => ({ platform_key: 'applemusic', captured_at: at, streams: s, source: sep19[3], payload_json: sep19[4] });
  const base = coolerPoints().filter((p) => p.platform_key === 'applemusic');

  // Sep 26 reads 2,100 (a partial scrape) and nothing follows yet.
  const pending = ws.normalizeCumulativeStreams(base.concat([read('2026-09-26', 2100)]));
  const p26 = pending[pending.length - 1];
  assert.equal(p26.streams, 9927, 'lifetime holds the confirmed level');
  assert.deepEqual(p26.unconfirmedDrop, { value: 2100, held: 9927 });
  assert.equal(p26.basisChange, undefined, 'not a restatement on one unconfirmed reading');
  const w = ws.weeklyStreamsChange(ws.lanesFromPoints(pending), { endDay: '2026-09-26' });
  assert.equal(ws.platformWeek(w, 'applemusic').gain, null, 'no fabricated +0 from the held level');
  assert.equal(ws.platformWeek(w, 'applemusic').noGainReason, 'unconfirmed-drop');
  assert.equal(ws.platformWeek(w, 'applemusic').lifetime, 9927, 'lifetime holds the confirmed level');
  assert.deepEqual(w.unconfirmed, [{ platform: 'applemusic', owner: null, date: '2026-09-26', value: 2100, held: 9927 }]);
  assert.deepEqual(w.basisChanged, []);

  // Oct 3 recovers → Sep 26 was a bad reading (clamped); the week is measured.
  const recovered = ws.normalizeCumulativeStreams(base.concat([read('2026-09-26', 2100), read('2026-10-03', 10150)]));
  assert.equal(recovered.find((p) => p.captured_at === '2026-09-26').clampedFrom, 2100);
  assert.equal(ws.platformWeek(ws.weeklyStreamsChange(ws.lanesFromPoints(recovered), { endDay: '2026-10-03' }), 'applemusic').gain, 223);

  // Oct 3 stays down → Sep 26 was a restatement; the lifetime is the new basis.
  const restated = ws.normalizeCumulativeStreams(base.concat([read('2026-09-26', 2100), read('2026-10-03', 2180)]));
  const r26 = restated.find((p) => p.captured_at === '2026-09-26');
  assert.deepEqual(r26.basisChange, { reason: 'restated', previous: 9927, previousAt: '2026-09-19' });
  assert.equal(restated[restated.length - 1].streams, 2180);
});

test('The Quiet Acres history: every row states which services were read and which gains span several weeks', () => {
  const lanes = [];
  for (let i = 0; i < BONES_MEMBERS.length; i++) {
    const pts = _aliasMetricPlatformKeys(BONES_ROWS.filter((r) => r[0] === i)
      .map(([, platform_key, captured_at, streams]) => ({ platform_key, captured_at, streams })));
    lanes.push(...ws.lanesFromPoints(ws.normalizeCumulativeStreams(pts), BONES_MEMBERS[i]));
  }
  const hist = ws.weeklyGainHistory(lanes, { endDay: '2026-07-01' });
  // Jun 10–17 (bucket 2 of the artist grid ending Jul 1): Spotify (the album's
  // main service) was not read at all, so the row is NOT a quiet week — it is
  // named partial.
  const b2 = hist.get(2);
  assert.deepEqual([b2.windowStart, b2.windowEnd], ['2026-06-10', '2026-06-17']);
  assert.deepEqual(b2.notCaptured.find((x) => x.platform === 'spotify'),
    { platform: 'spotify', lastCapture: '2026-05-31', nextCapture: '2026-06-24', windowStart: '2026-06-10', windowEnd: '2026-06-17' });
  assert.equal(b2.partial, true);
  assert.equal(b2.perPlatform.some((p) => p.platform === 'spotify'), false);
  assert.ok(b2.combined.excludedPlatforms.some((x) => x.platform === 'spotify' && x.reason === 'not-read-in-bucket'));
  // Jun 17–24: Spotify's +14,953 spans May 31 → Jun 24 (3 buckets) and says so.
  const sp = hist.get(1).perPlatform.find((p) => p.platform === 'spotify');
  assert.deepEqual(sp, {
    platform: 'spotify', fromDate: '2026-05-31', toDate: '2026-06-24', gain: 14953, weeks: 3,
    spanMinDays: 24, spanMaxDays: 24, windowStart: '2026-06-17', windowEnd: '2026-06-24',
    spanDays: 24, perWeek: 4361.3,
  });
  // Deprecated read-only aliases for ledger callers (sheets-sync) until U2.
  assert.deepEqual([sp.abs, sp.from, sp.to], [14953, '2026-05-31', '2026-06-24']);
  for (const row of hist.values()) {
    assert.equal(row.gain, undefined, 'no bare row gain');
    // r19-a (D14): a rounded service (YouTube Music) is never in the sum.
    const summed = row.perPlatform.filter((p) => p.platform !== 'youtubemusic');
    assert.equal(row.combined.gain, summed.length ? summed.reduce((a, p) => a + p.gain, 0) : null);
  }
});

test('read model · Elias: the Sep 12 restatement is one artist-wide verdict on the release page and the catalog', () => {
  const db = freshDb();
  seedAccount(db, MAX, 'Elias Thorne');
  const idOf = (t, i) => `max-apple-${String(i).padStart(2, '0')}`;
  MAX_APPLE.forEach(([title], i) => seedRelease(db, idOf(title, i), MAX, title));
  for (const p of maxApplePoints(idOf)) seedPoint(db, p.release_id, p.platform_key, p.captured_at, p.streams, p.source, p.payload_json);

  const sept = loadReleaseDetail(MAX, idOf('', 1));
  const apple = sept.table.find((r) => r.platformKey === 'applemusic');
  assert.equal(apple.total, 521);
  assert.equal(apple.week, 59, 'was 2 (519 kept as the maximum)');
  assert.deepEqual(apple.basisChange, { reason: 'restated', date: '2026-09-12', previous: 519, previousDate: '2026-09-06' });
  assert.equal(sept.history[0].delta, 59);
  assert.deepEqual(sept.history[0].perPlatform.map((p) => [p.platform, p.fromDate, p.toDate, p.gain, p.weeks]), [['applemusic', '2026-09-12', '2026-09-19', 59, 1]]);

  const card = loadDiscography(MAX).summary.find((s) => s.label === 'Catalog streams');
  assert.equal(card.delta, 664, 'was 607');
  closeDatabase();
});
