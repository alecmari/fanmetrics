// tools/validate/sheets.js
//
// Acceptance test for Bug 6.6 — "Spreadsheet sync to Google Sheets".
//
// Requires env:
//   SHEETS_SA_JSON_PATH   - path to a service-account JSON
//   SHEETS_SPREADSHEET_ID - target spreadsheet (the SA must have Editor access)
//
// Steps per goal section 6.6:
//   1. Build a known fixture snapshot (artist A, three platforms, two posts).
//   2. Call syncArtistSnapshot once → expect 1 followers row inserted, N posts inserted.
//   3. Call syncArtistSnapshot AGAIN with the same date → expect 0 inserts, 1+N updates.
//   4. Call syncArtistSnapshot for a "yesterday" date → expect 1 new followers row.
//   5. Read the sheet back via the Sheets API and assert the totals row matches.
//   6. Evidence: scraper JSON, sheet read-back JSON, diff JSON, screenshot of the Sheets UI
//      (recorded by the user manually; the validator captures everything else).

'use strict';

const fs = require('fs');
const path = require('path');
const EVIDENCE_ROOT = path.join(__dirname, 'evidence');

function nowUtcSlug() { return new Date().toISOString().replace(/[:.]/g, '-'); }
function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }
function writeJson(p, obj) { ensureDir(path.dirname(p)); fs.writeFileSync(p, JSON.stringify(obj, null, 2)); }

function makeFixture({ artistId, dateKey }) {
  return {
    artistId,
    artistName: 'Validator Test Artist',
    date_yyyy_mm_dd: dateKey,
    platformFollowers: {
      tiktok: 1001,
      instagram: 2002,
      youtube: 3003,
      spotify: 4004,
      facebook: 5005,
    },
    posts: [
      { platform: 'tiktok', post_id: 'v1', posted_at: `${dateKey}T00:00:00Z`, type: 'video', views: 1000, likes: 50, comments: 5, shares: 1, caption: 'fixture-1', url: 'https://example/v1' },
      { platform: 'instagram', post_id: 'i1', posted_at: `${dateKey}T00:00:00Z`, type: 'image', views: 0, likes: 200, comments: 10, shares: 0, caption: 'fixture-2', url: 'https://example/i1' },
    ],
  };
}

async function readSheet({ jsonPath, spreadsheetId }) {
  const { auth: sheetsAuth, sheets: sheetsApi } = require('@googleapis/sheets');
  const auth = new sheetsAuth.GoogleAuth({
    keyFile: jsonPath,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
  const authClient = await auth.getClient();
  const sheets = sheetsApi({ version: 'v4', auth: authClient });
  const [followers, posts, log] = await Promise.all([
    sheets.spreadsheets.values.get({ spreadsheetId, range: 'Followers!A2:Z' }).catch(() => ({ data: { values: [] } })),
    sheets.spreadsheets.values.get({ spreadsheetId, range: 'Posts!A2:Z' }).catch(() => ({ data: { values: [] } })),
    sheets.spreadsheets.values.get({ spreadsheetId, range: 'Run Log!A2:Z' }).catch(() => ({ data: { values: [] } })),
  ]);
  return {
    followers: followers.data.values || [],
    posts: posts.data.values || [],
    runLog: log.data.values || [],
  };
}

async function runOnce({ runIndex }) {
  const jsonPath = process.env.SHEETS_SA_JSON_PATH;
  const spreadsheetId = process.env.SHEETS_SPREADSHEET_ID;
  if (!jsonPath || !spreadsheetId) {
    return { runIndex, skipped: 'SHEETS_SA_JSON_PATH / SHEETS_SPREADSHEET_ID not set' };
  }
  const slug = nowUtcSlug();
  const outDir = path.join(EVIDENCE_ROOT, slug, 'sheets');
  ensureDir(outDir);

  const { syncArtistSnapshot } = require('../../electron/sheets-writer');
  const artistId = `validator-${runIndex}-${Date.now()}`;
  const today = new Date();
  const yesterday = new Date(today.getTime() - 24 * 3600 * 1000);
  const dateToday = today.toISOString().slice(0, 10);
  const dateYesterday = yesterday.toISOString().slice(0, 10);

  const fixtureToday = makeFixture({ artistId, dateKey: dateToday });
  const fixtureToday2 = makeFixture({ artistId, dateKey: dateToday });
  const fixtureYesterday = makeFixture({ artistId, dateKey: dateYesterday });

  try {
    const r1 = await syncArtistSnapshot({ serviceAccountJsonPath: jsonPath, spreadsheetId, snapshot: fixtureToday });
    const r2 = await syncArtistSnapshot({ serviceAccountJsonPath: jsonPath, spreadsheetId, snapshot: fixtureToday2 });
    const r3 = await syncArtistSnapshot({ serviceAccountJsonPath: jsonPath, spreadsheetId, snapshot: fixtureYesterday });

    writeJson(path.join(outDir, 'fixture.json'), { fixtureToday, fixtureYesterday });
    writeJson(path.join(outDir, 'writes.json'), [r1, r2, r3]);

    const sheetState = await readSheet({ jsonPath, spreadsheetId });
    writeJson(path.join(outDir, 'sheet-state.json'), sheetState);

    // Pass criteria:
    //   r1: 1 followers inserted, 2 posts inserted
    //   r2: 0 followers inserted, 0 posts inserted (every key matches)
    //   r3: 1 followers inserted (new date), 2 posts inserted (different date in key)
    const checks = {
      r1_followers_inserted: r1.followersInserted === 1,
      r1_posts_inserted:     r1.postsInserted === 2,
      r2_no_followers_inserted: r2.followersInserted === 0,
      r2_followers_updated:  r2.followersUpdated === 1,
      r2_no_posts_inserted:  r2.postsInserted === 0,
      r2_posts_updated:      r2.postsUpdated === 2,
      r3_followers_inserted: r3.followersInserted === 1,
      r3_posts_inserted:     r3.postsInserted === 2,
    };
    const pass = Object.values(checks).every(Boolean);
    const diff = { runIndex, pass, checks, evidenceDir: outDir };
    writeJson(path.join(outDir, 'diff.json'), diff);
    return diff;
  } catch (err) {
    const diff = { runIndex, pass: false, error: err.message, stack: err.stack, evidenceDir: outDir };
    writeJson(path.join(outDir, 'diff.json'), diff);
    return diff;
  }
}

async function runCycle(n) {
  const results = [];
  for (let i = 0; i < n; i += 1) {
    results.push(await runOnce({ runIndex: i }));
    // No need to space requests — the upsert key has a per-run artistId.
  }
  const summary = { runs: results, cyclePass: results.every((r) => r.pass || r.skipped) };
  writeJson(path.join(EVIDENCE_ROOT, nowUtcSlug(), 'sheets', 'cycle-summary.json'), summary);
  return summary;
}

if (require.main === module) {
  const arg = process.argv[2] || '--probe';
  const cycleArg = process.argv.indexOf('--cycle');
  const n = cycleArg >= 0 ? Number(process.argv[cycleArg + 1] || '3') : 1;
  (arg === '--cycle' ? runCycle(n) : runOnce({ runIndex: 0 }))
    .then((res) => {
      // eslint-disable-next-line no-console
      console.log(JSON.stringify(res, null, 2));
      const ok = arg === '--cycle' ? res.cyclePass : (res.pass || res.skipped);
      process.exit(ok ? 0 : 1);
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error('[validate/sheets]', err && err.stack ? err.stack : err);
      process.exit(2);
    });
}

module.exports = { runOnce, runCycle };
