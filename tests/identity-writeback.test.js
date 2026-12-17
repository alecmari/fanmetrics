'use strict';

// ---------------------------------------------------------------------------
// U3c / OG-6 — THE IDENTITY WRITE-BACK, and the hardening of the one
// pre-existing scrape→config backfill.
//
// OG-6 approved a write-back in ONE narrow shape: write-once-on-first-
// observation, refuse-on-disagreement as a typed refusal for owner
// adjudication, identity-aware never-clobber, and an OG-9(b) first-observed
// timestamp beside every captured id. This file is that shape, asserted.
//
// The mirror is why the landing site is not negotiable. `account_platforms` is
// REBUILT from accounts.json on every save, so a direct SQLite `UPDATE` is
// erased on the next mirror pass and `pc.channelId` never reaches `external_id`
// at all. §4 below proves both halves of that with a real migrated database —
// it is the test that stops the whole class of erased-backfill defect.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const {
  ACTION,
  REFUSAL,
  NOOP_REASON,
  planIdentityWriteBack,
  applyIdentityWriteBack,
} = require('../electron/v2/write-models/identity-writeback');
const { deriveIdentity } = require('../src/shared/identity-census');

const YTM_MAX = 'UC0UonqKOEZ_ctegvDces44J';
const YTM_OTHER = 'UCHpfYuMafDRlvVJyynY-YMW';
const TWITCH_ID = '104958212';
const FB_ID = '100064123456789';
const NOW = '2026-08-05T12:00:00.000Z';
const LATER = '2026-08-06T12:00:00.000Z';

const twitchPayload = (id) => ({
  platform: 'Twitch', username: 'EliasThorneMusic',
  external_id: id, identity_source: id ? 'helix_get_users' : null,
  canonical_login: 'eliasthornemusic',
});
const ytmPayload = (id, source) => ({
  platform: 'YouTube Music', username: 'Elias Thorne III',
  artist_id: id, artist_id_source: id ? (source || 'subscribe_button') : null,
  artist_id_agrees_with_profile_url: true,
});

// ---------------------------------------------------------------------------
// §1. WRITE-ONCE ON FIRST OBSERVATION, and idempotence.
// ---------------------------------------------------------------------------

test('§1 the first observation writes the id, its provenance and its timestamp', () => {
  const pc = { username: 'eliasthornemusic' };
  const decision = planIdentityWriteBack({
    platformKey: 'twitch', platformConfig: pc, payload: twitchPayload(TWITCH_ID), now: NOW,
  });
  assert.equal(decision.action, ACTION.WRITE);
  assert.equal(decision.captured_id, TWITCH_ID);
  assert.equal(decision.captured_source, 'helix_get_users');
  assert.equal(decision.external_key, `user_id:${TWITCH_ID}`);
  assert.equal(decision.subject_ref, `acct:twitch:user_id:${TWITCH_ID}`);
  assert.equal(decision.first_observed_at, NOW);
  assert.equal(decision.first_observation, true);

  assert.equal(applyIdentityWriteBack(pc, decision), true);
  assert.equal(pc.externalId, TWITCH_ID);
  assert.equal(pc.externalIdSource, 'helix_get_users');
  assert.equal(pc.externalIdFirstObservedAt, NOW);
  // The operator-typed handle is untouched — the write-back lands in a
  // different field from the A4 username backfill, deliberately.
  assert.equal(pc.username, 'eliasthornemusic');
  // And the slot now resolves, which is the whole point of the unit.
  const row = deriveIdentity('acct-a', 'Elias Thorne', 'twitch', pc);
  assert.equal(row.resolved, true);
  assert.equal(row.sync_eligibility, 'eligible');
  assert.equal(row.subject_ref, `acct:twitch:user_id:${TWITCH_ID}`);
});

test('§1 BACKFILL IDEMPOTENCE: the second run performs no write at all', () => {
  const pc = { username: 'eliasthornemusic' };
  const first = planIdentityWriteBack({
    platformKey: 'twitch', platformConfig: pc, payload: twitchPayload(TWITCH_ID), now: NOW,
  });
  applyIdentityWriteBack(pc, first);
  const afterFirst = JSON.stringify(pc);

  // A LATER run, a later clock, the same captured id.
  const second = planIdentityWriteBack({
    platformKey: 'twitch', platformConfig: pc, payload: twitchPayload(TWITCH_ID), now: LATER,
  });
  assert.equal(second.action, ACTION.NOOP);
  assert.equal(second.reason, NOOP_REASON.ALREADY_RECORDED);
  assert.equal(applyIdentityWriteBack(pc, second), false, 'a NOOP must not be applicable');
  assert.equal(JSON.stringify(pc), afterFirst, 'the identity surface must be byte-identical');
  // EXACTLY ONE first-observed timestamp, and it is the FIRST one — a
  // restamped timestamp would destroy the only signal that makes a reused
  // platform id detectable after the fact (OG-9b).
  assert.equal(pc.externalIdFirstObservedAt, NOW);

  // A third run changes nothing either.
  const third = planIdentityWriteBack({
    platformKey: 'twitch', platformConfig: pc, payload: twitchPayload(TWITCH_ID), now: LATER,
  });
  assert.equal(third.action, ACTION.NOOP);
  assert.equal(JSON.stringify(pc), afterFirst);
});

test('§1 a run that captured nothing is a NOOP, not a refusal — and "" is not a capture', () => {
  // D-U3C-4: `''` and `null` are ONE fact. youtubemusic keeps emitting
  // `artist_id: ''` in the nothing-captured case under the ratified
  // additive-only law; reading it as "captured but empty" would make the slot
  // look captured on every run that captured nothing.
  for (const payload of [ytmPayload(''), ytmPayload(null), {}, { artist_id: '   ' }]) {
    const pc = { username: `music.youtube.com/channel/${YTM_MAX}` };
    const decision = planIdentityWriteBack({
      platformKey: 'youtubemusic', platformConfig: pc, payload, now: NOW,
    });
    assert.equal(decision.action, ACTION.NOOP, `${JSON.stringify(payload)} must be a NOOP`);
    assert.equal(decision.reason, NOOP_REASON.NO_CAPTURED_ID);
    assert.equal(pc.externalId, undefined);
  }
});

test('§1 a platform with no rule, and one with no capture path, both NOOP', () => {
  assert.equal(planIdentityWriteBack({
    platformKey: 'bluesky', platformConfig: { username: 'x.bsky.social' },
    payload: { external_id: '123' }, now: NOW,
  }).reason, NOOP_REASON.NO_RULE);
  assert.equal(planIdentityWriteBack({
    platformKey: 'spotify', platformConfig: { externalId: 'gFyiryX77cTr3khbHAAcUC' },
    payload: { artist_id: 'gFyiryX77cTr3khbHAAcUC' }, now: NOW,
  }).reason, NOOP_REASON.NO_CAPTURE_PATH);
});

// ---------------------------------------------------------------------------
// §2. REFUSE ON DISAGREEMENT — OS-P4.5 at the capture layer.
// ---------------------------------------------------------------------------

test('§2 a captured id disagreeing with a stored id is a TYPED REFUSAL, and nothing changes', () => {
  const pc = {
    username: 'eliasthornemusic',
    externalId: TWITCH_ID,
    externalIdSource: 'helix_get_users',
    externalIdFirstObservedAt: NOW,
  };
  const before = JSON.stringify(pc);
  const decision = planIdentityWriteBack({
    platformKey: 'twitch', platformConfig: pc, payload: twitchPayload('987654321'), now: LATER,
  });
  // Half one: the refusal is EMITTED, typed, and names both values.
  assert.equal(decision.action, ACTION.REFUSE);
  assert.equal(decision.code, REFUSAL.DISAGREEMENT);
  assert.equal(decision.stored_id, TWITCH_ID);
  assert.equal(decision.captured_id, '987654321');
  assert.match(decision.message, /owner adjudication, never silently re-keyed/);
  // Half two: NOTHING changed. A silent re-key would move every future
  // observation of this slot onto a different subject_ref — and subject_ref is
  // also the tombstone and dedup join key.
  assert.equal(applyIdentityWriteBack(pc, decision), false);
  assert.equal(JSON.stringify(pc), before);
  assert.equal(deriveIdentity('a', 'A', 'twitch', pc).external_key, `user_id:${TWITCH_ID}`);
});

test('§2 an unparseable captured id is refused, never repaired into something that passes', () => {
  for (const bad of ['eliasthornemusic', '104958212/', '104958212?x=1', 'user_id:104958212']) {
    const pc = { username: 'eliasthornemusic' };
    const decision = planIdentityWriteBack({
      platformKey: 'twitch', platformConfig: pc, payload: twitchPayload(bad), now: NOW,
    });
    assert.equal(decision.action, ACTION.REFUSE, `${bad} must be refused`);
    assert.equal(decision.code, REFUSAL.UNPARSEABLE);
    assert.equal(pc.externalId, undefined);
  }
});

test('§2 an id arriving with no provenance marker is refused as undischargeable', () => {
  const pc = { username: 'eliasthornemusic' };
  const decision = planIdentityWriteBack({
    platformKey: 'twitch', platformConfig: pc,
    payload: { external_id: TWITCH_ID, identity_source: null }, now: NOW,
  });
  assert.equal(decision.action, ACTION.REFUSE);
  assert.equal(decision.code, REFUSAL.NO_PROVENANCE);
  assert.match(decision.message, /can never discharge a proof obligation/);
  assert.equal(pc.externalId, undefined);
});

// ---------------------------------------------------------------------------
// §3. IDENTITY-AWARE NEVER-CLOBBER.
// ---------------------------------------------------------------------------

test('§3 a write that would out-rank an existing resolvable identity is REFUSED', () => {
  // The live shape: the UC id sits in `username`, a HANDLE-semantic field that
  // only the profile-URL normalizer can read. `externalId` is FIRST in field
  // precedence, so landing a DIFFERENT id there would out-rank and effectively
  // erase that anchor without overwriting one byte of it.
  const pc = { username: `music.youtube.com/channel/${YTM_MAX}` };
  const before = JSON.stringify(pc);
  const decision = planIdentityWriteBack({
    platformKey: 'youtubemusic', platformConfig: pc, payload: ytmPayload(YTM_OTHER), now: NOW,
  });
  assert.equal(decision.action, ACTION.REFUSE);
  assert.equal(decision.code, REFUSAL.WOULD_REKEY);
  assert.deepEqual(decision.conflicting_fields, [{ field: 'username', derives: `channel:${YTM_MAX}` }]);
  assert.equal(JSON.stringify(pc), before);
});

test('§3 a write AGREEING with an existing resolvable identity is allowed', () => {
  // Agreement is not a conflict: the id simply moves into the field the rule
  // reads first, and the slot resolves to the SAME subject_ref it already would.
  const pc = { username: `music.youtube.com/channel/${YTM_MAX}?si=R4Zo4aPbm2iA9q4a` };
  const wasResolving = deriveIdentity('a', 'A', 'youtubemusic', { url: pc.username });
  const decision = planIdentityWriteBack({
    platformKey: 'youtubemusic', platformConfig: pc, payload: ytmPayload(YTM_MAX), now: NOW,
  });
  assert.equal(decision.action, ACTION.WRITE);
  applyIdentityWriteBack(pc, decision);
  assert.equal(pc.externalId, YTM_MAX);
  assert.equal(pc.username, `music.youtube.com/channel/${YTM_MAX}?si=R4Zo4aPbm2iA9q4a`,
    'the anchor it agrees with is never destroyed either');
  assert.equal(deriveIdentity('a', 'A', 'youtubemusic', pc).external_key, wasResolving.external_key);
});

test('§3 FACEBOOK: the candidate is computed and NOT landed while the owner gates are open', () => {
  const pc = { username: 'eliasthornemusic' };
  const decision = planIdentityWriteBack({
    platformKey: 'facebook', platformConfig: pc,
    payload: { page_id: FB_ID, page_id_source: 'og_html' }, now: NOW,
  });
  // The machinery ran end to end: parsed, format-checked, candidate derived.
  assert.equal(decision.action, ACTION.REFUSE);
  assert.equal(decision.code, REFUSAL.OWNER_GATE_OPEN);
  assert.equal(decision.candidate_external_key, `fbid:${FB_ID}`);
  assert.ok(decision.open_owner_gates.length >= 2);
  assert.match(decision.message, /would resolve the slot and lift the row/);
  // And the row stays local_only, with the blocking gate visible.
  assert.equal(applyIdentityWriteBack(pc, decision), false);
  assert.equal(pc.externalId, undefined);
  assert.equal(deriveIdentity('a', 'A', 'facebook', pc).sync_eligibility, 'local_only');
});

// ---------------------------------------------------------------------------
// §4. THE MIRROR-ERASURE REGRESSION — the reason the backfill lands in
// accounts.json and nowhere else.
// ---------------------------------------------------------------------------

const DB_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-writeback-'));
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { mirrorAccountsData, upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');

let dbCounter = 0;
function freshDb() {
  closeDatabase();
  dbCounter += 1;
  return bootstrap(path.join(DB_BASE, `wb-${dbCounter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch { /* teardown only */ }
  try { fs.rmSync(DB_BASE, { recursive: true, force: true }); } catch { /* teardown only */ }
});

function readSlot(accountId, platformKey) {
  return getDb().prepare(
    'SELECT username, page_id, external_id, profile_url FROM account_platforms WHERE account_id = ? AND platform_key = ?'
  ).get(accountId, platformKey);
}

test('§4 a value written ONLY to SQLite is ERASED by the next mirror pass', () => {
  freshDb();
  const accountsJson = {
    revision: 1,
    accounts: [{
      id: 'acct-a', name: 'Elias Thorne',
      platforms: { youtubemusic: { username: `music.youtube.com/channel/${YTM_MAX}` } },
    }],
  };
  mirrorAccountsData(accountsJson);
  assert.equal(readSlot('acct-a', 'youtubemusic').external_id, null);

  // The defect this test exists to stop: a "backfill" applied straight to the
  // mirror table. It looks like it worked...
  upsertAccount({ id: 'acct-a', name: 'Elias Thorne' });
  upsertPlatform({
    accountId: 'acct-a', platformKey: 'youtubemusic', basePlatform: 'youtubemusic',
    username: `music.youtube.com/channel/${YTM_MAX}`, externalId: YTM_MAX,
  });
  assert.equal(readSlot('acct-a', 'youtubemusic').external_id, YTM_MAX, 'the direct write appears to land');

  // ...until anything at all saves accounts.json again.
  mirrorAccountsData(accountsJson);
  assert.equal(readSlot('acct-a', 'youtubemusic').external_id, null,
    'a SQLite-only backfill is not a backfill, it is a delay');
});

test('§4 identity written through the accounts.json write model SURVIVES a mirror rebuild', () => {
  freshDb();
  const pc = { username: `music.youtube.com/channel/${YTM_MAX}` };
  const accountsJson = {
    revision: 1,
    accounts: [{ id: 'acct-a', name: 'Elias Thorne', platforms: { youtubemusic: pc } }],
  };
  mirrorAccountsData(accountsJson);

  // The sanctioned path: the write-back mutates the accounts.json object, and
  // the store's own save re-mirrors it.
  const decision = planIdentityWriteBack({
    platformKey: 'youtubemusic', platformConfig: pc, payload: ytmPayload(YTM_MAX), now: NOW,
  });
  assert.equal(decision.action, ACTION.WRITE);
  applyIdentityWriteBack(pc, decision);
  mirrorAccountsData(accountsJson);

  const row = readSlot('acct-a', 'youtubemusic');
  assert.equal(row.external_id, YTM_MAX);
  // It survives every subsequent mirror pass, which is what "backfilled" means.
  for (let i = 0; i < 3; i += 1) mirrorAccountsData(accountsJson);
  assert.equal(readSlot('acct-a', 'youtubemusic').external_id, YTM_MAX);
  // And the OG-9(b) timestamp rode along inside config_json.
  const config = JSON.parse(getDb().prepare(
    'SELECT config_json FROM account_platforms WHERE account_id = ? AND platform_key = ?'
  ).get('acct-a', 'youtubemusic').config_json);
  assert.equal(config.externalIdFirstObservedAt, NOW);
  assert.equal(config.externalIdSource, 'subscribe_button');
});

test('§4 pc.channelId is NOT a landing site — no such mapping exists', () => {
  freshDb();
  mirrorAccountsData({
    revision: 1,
    accounts: [{
      id: 'acct-a', name: 'Elias Thorne',
      platforms: { youtubemusic: { username: 'max', channelId: YTM_MAX } },
    }],
  });
  assert.equal(readSlot('acct-a', 'youtubemusic').external_id, null,
    'a value written to pc.channelId never reaches external_id');
});

// ---------------------------------------------------------------------------
// §5. THE SCRAPER-RUNNER USERNAME-CLOBBER HARDENING (regression).
//
// The A4 backfill overwrites `pc.username` with the scraped DISPLAY NAME when
// the stored value is empty, a URL, or an opaque id. Its `isUrl` arm fires on
// anything containing `://`, so a youtubemusic slot re-pasted WITH a scheme
// would have its sole identity anchor replaced by "Elias Thorne III". Both live
// rows survive today only by the accident of having been pasted scheme-less.
// ---------------------------------------------------------------------------

const origResolve = Module._resolveFilename;
const origLoad = Module._load;
const electronStub = { app: { getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [] } };

function installElectronStub() {
  Module._resolveFilename = function patched(request, parent, ...rest) {
    if (request === 'electron') return request;
    return origResolve.call(this, request, parent, ...rest);
  };
  Module._load = function patched(request, parent, ...rest) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, ...rest);
  };
}

function stubModule(relative, exports) {
  const resolved = require.resolve(path.join('..', relative));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

// Runs one scrape through the REAL runner with a stubbed store, and returns the
// account object as the runner left it.
async function runOnce({ platformKey, basePlatform, storedConfig, scrapeResult }) {
  freshDb();
  installElectronStub();
  const account = {
    id: 'acct-a', name: 'Elias Thorne',
    platforms: { [platformKey]: { enabled: true, ...storedConfig } },
  };
  const saved = [];
  stubModule('electron/store', {
    isTombstoned: () => false,
    loadSettings: () => ({}),
    loadAccounts: () => ({ accounts: [account] }),
    saveAnalyticsData: async () => {},
    loadLatestData: () => null,
    updateAccount: async (a) => { saved.push(JSON.parse(JSON.stringify(a))); },
  });
  stubModule('electron/usage-tracker', {
    COST_ESTIMATES: { [basePlatform]: { total: 0 } }, logScrapeRun: () => {},
  });
  stubModule('electron/v2/ingest/scrape-runs-mirror', {
    mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
    RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
    STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
  });
  stubModule('electron/comments-runner', { runCommentsScrape: async () => {} });
  const scraperPath = require.resolve(path.join('..', 'src', 'scrapers', `${basePlatform}.js`));
  require.cache[scraperPath] = {
    id: scraperPath, filename: scraperPath, loaded: true,
    exports: { scrape: async () => scrapeResult },
  };
  delete require.cache[require.resolve('../electron/scraper-runner')];
  const runner = require('../electron/scraper-runner');
  await runner.runScraper('acct-a', platformKey, () => {});
  return { account, saved };
}

test('§5 a resolvable youtubemusic URL in `username` survives a scrape returning a display name', async () => {
  // The dossier's exact live shape, re-pasted WITH a scheme so the `isUrl` arm
  // of the pre-existing guard fires. Before the hardening this replaced the
  // sole identity anchor with "Elias Thorne III".
  const stored = `https://music.youtube.com/channel/${YTM_MAX}`;
  const { account } = await runOnce({
    platformKey: 'youtubemusic', basePlatform: 'youtubemusic',
    storedConfig: { username: stored },
    scrapeResult: {
      platform: 'YouTube Music', username: 'Elias Thorne III',
      artist_id: YTM_MAX, artist_id_source: 'subscribe_button',
      artist_id_agrees_with_profile_url: true,
      followers: 1000, followers_source: 'exact', recent_posts: [],
    },
  });
  const pc = account.platforms.youtubemusic;
  assert.equal(pc.username, stored, 'the identity anchor must survive the display name');
  assert.notEqual(pc.username, 'Elias Thorne III');
  // And the write-back landed the id in its own field, so the slot now resolves.
  assert.equal(pc.externalId, YTM_MAX);
  assert.equal(pc.externalIdSource, 'subscribe_button');
  assert.ok(pc.externalIdFirstObservedAt, 'OG-9(b): a first-observed timestamp beside the id');
  assert.equal(deriveIdentity('acct-a', 'Elias Thorne', 'youtubemusic', pc).sync_eligibility, 'eligible');
});

test('§5 a scheme-less resolvable URL is protected too — not merely the scheme-ful one', async () => {
  const stored = `music.youtube.com/channel/${YTM_MAX}`;
  const { account } = await runOnce({
    platformKey: 'youtubemusic', basePlatform: 'youtubemusic',
    storedConfig: { username: stored },
    scrapeResult: {
      platform: 'YouTube Music', username: 'Elias Thorne III',
      artist_id: YTM_MAX, artist_id_source: 'subscribe_button',
      followers: 1000, followers_source: 'exact', recent_posts: [],
    },
  });
  assert.equal(account.platforms.youtubemusic.username, stored);
});

test('§5 the A4 backfill still works for a value that carries no identity at all', async () => {
  // The hardening must REFUSE more, not break the feature. A slot whose stored
  // username derives no external_key is still relabelled from the scrape.
  const { account } = await runOnce({
    platformKey: 'youtubemusic', basePlatform: 'youtubemusic',
    storedConfig: { username: 'https://music.youtube.com/playlist?list=OLAK5uy_junk' },
    scrapeResult: {
      platform: 'YouTube Music', username: 'Elias Thorne III',
      artist_id: '', artist_id_source: null,
      followers: 1000, followers_source: 'exact', recent_posts: [],
    },
  });
  assert.equal(account.platforms.youtubemusic.username, 'Elias Thorne III');
});

test('§5 a twitch login in `username` is relabelled, and the numeric id lands separately', async () => {
  // A Twitch login derives no external_key (the rule authorizes no handle), so
  // the display-name backfill is free to run — while the identity write-back
  // puts the immutable numeric id where identity actually lives.
  const { account } = await runOnce({
    platformKey: 'twitch', basePlatform: 'twitch',
    storedConfig: { username: '' },
    scrapeResult: {
      platform: 'Twitch', username: 'EliasThorneMusic',
      external_id: TWITCH_ID, identity_source: 'helix_get_users', canonical_login: 'eliasthornemusic',
      followers: 10, followers_source: 'exact', recent_posts: [],
    },
  });
  const pc = account.platforms.twitch;
  assert.equal(pc.username, 'EliasThorneMusic');
  assert.equal(pc.externalId, TWITCH_ID);
  assert.equal(deriveIdentity('acct-a', 'Elias Thorne', 'twitch', pc).external_key, `user_id:${TWITCH_ID}`);
});

test('§5 a captured id disagreeing with the stored one leaves the slot untouched', async () => {
  const { account } = await runOnce({
    platformKey: 'twitch', basePlatform: 'twitch',
    storedConfig: {
      username: 'EliasThorneMusic', externalId: TWITCH_ID,
      externalIdSource: 'helix_get_users', externalIdFirstObservedAt: NOW,
    },
    scrapeResult: {
      platform: 'Twitch', username: 'EliasThorneMusic',
      external_id: '987654321', identity_source: 'helix_get_users',
      followers: 10, followers_source: 'exact', recent_posts: [],
    },
  });
  const pc = account.platforms.twitch;
  assert.equal(pc.externalId, TWITCH_ID, 'the stored identity is never silently re-keyed');
  assert.equal(pc.externalIdFirstObservedAt, NOW);
});
