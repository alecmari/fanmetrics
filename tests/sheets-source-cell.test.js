// Unit tests for the Sheets source wording (3.2.0 Gemini A.7: the reader can
// tell exact from rounded per platform).
//
// 2026-09-25 optimize-16 w2pre (unit 2.12, decision 17): the Followers row
// and its comma-joined "followers_sources" cell were retired with the legacy
// JSON-fed Followers tab (it summed persona accounts into one cell and ranked
// sources to pick one per base platform). The provenance now rides on every
// dated "Audience by week" row: a "Source" cell with the recorded tag in
// words, and an "Exact?" cell. Each account is its own row, so no rank is
// needed to pick between two accounts' sources.

const { test } = require('node:test');
const assert = require('node:assert');
const { DatabaseSync } = require('node:sqlite');

const S = require('../electron/sheets-sync');
const { sourceWords } = S.__test;
const A = Object.fromEntries(S.AUDIENCE_HEADER.map((h, i) => [h, i]));

test('sourceWords: each recorded tag in words, the raw tag kept in brackets', () => {
  assert.equal(sourceWords('exact'), 'exact count (exact)');
  assert.equal(sourceWords('graph'), 'official API (graph)');
  assert.equal(sourceWords('og_likes'), 'page likes, not followers (og_likes)');
  assert.equal(sourceWords('rounded'), 'rounded count shown by the platform (rounded)');
  assert.equal(sourceWords('unknown'), 'older import, unlabelled (unknown)');
  assert.equal(sourceWords(null), 'not labelled');
  assert.equal(sourceWords(''), 'not labelled');
  assert.equal(sourceWords('something_new'), 'something_new');
});

function db() {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, archived_at TEXT);
    CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
    CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
      label TEXT, username TEXT, persona_id TEXT);
    CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT,
      followers INTEGER, monthly_listeners INTEGER, listeners INTEGER, followers_source TEXT);
    INSERT INTO accounts VALUES ('a', 'Elias Thorne', NULL);
    INSERT INTO daily_snapshots VALUES ('a', 'tiktok', 'tiktok', '2026-04-19', 88300, NULL, NULL, NULL);
    INSERT INTO daily_snapshots VALUES ('a', 'tiktok', 'tiktok', '2026-05-25', 87995, NULL, NULL, 'exact');
    INSERT INTO daily_snapshots VALUES ('a', 'facebook', 'facebook', '2026-05-25', 13000, NULL, NULL, 'rounded');
    INSERT INTO daily_snapshots VALUES ('a', 'facebook_2', 'facebook', '2026-05-25', 1479, NULL, NULL, 'exact');
  `);
  return d;
}

test('each account carries its own source; a compound account is never folded into its base', () => {
  const rows = S.buildAudienceRows(db(), { id: 'a', name: 'Elias Thorne' }, { today: '2026-09-25' })
    .filter((r) => r[A['Week ends']] === '2026-05-25');
  const fb = rows.find((r) => r[A['Platform key']] === 'facebook');
  const fb2 = rows.find((r) => r[A['Platform key']] === 'facebook_2');
  assert.equal(fb[A.Source], 'rounded count shown by the platform (rounded)');
  assert.match(fb[A['Exact?']], /^≈ approximate/);
  assert.equal(fb2[A.Source], 'exact count (exact)');
  assert.equal(fb2[A['Exact?']], 'exact');
  assert.equal(fb2[A.Platform], 'Facebook (2)');
});

test('an untagged display-rounded reading beside exact readings is marked ≈ (TikTok 88,300 in April)', () => {
  const rows = S.buildAudienceRows(db(), { id: 'a', name: 'Elias Thorne' }, { today: '2026-09-25' });
  const apr = rows.find((r) => r[A['Platform key']] === 'tiktok' && r[A['As of']] === '2026-04-19');
  assert.equal(apr[A.Value], 88300);
  assert.equal(apr[A.Source], 'not labelled');
  assert.match(apr[A['Exact?']], /≈ approximate \(looks rounded/);
});
