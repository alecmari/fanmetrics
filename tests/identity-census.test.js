'use strict';

// Contract tests for the §2.5 identity census + dry-run convergence tooling.
//
// Structure:
//   §1  fixture integrity — synthetic-only, real accounts.json SHAPE
//   §2  census counts, and the datasets it refuses outright
//   §3  the normalization table is PINNED (rows, forms, provenance, gaps)
//   §4  normalization behavior, including what must NOT normalize
//   §5  duplicate detection — all four local UUIDs, and the fuzzy pair
//   §6  convergence classes: exact / fuzzy / unresolved
//   §7  the four-duplicate cluster → ONE proposed identity, 4 tagged rows
//   §8  device tagging is fail-closed
//   §9  ambiguous merges are FOR-OWNER-APPROVAL, never auto-merged
//   §10 negative controls — same name / different id, tombstones
//   §11 determinism
//   §12 the module imports no store and touches no filesystem
//   §13 the CLI refuses live user-data paths
//   §14 owner affirmations are SCOPED — one account, one slot, one captured id
//
// EVERY dataset in this file is synthetic. No test here reads an Electron
// userData directory, opens the real accounts.json, or writes a mapping.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const census = require('../src/shared/identity-census');
const {
  ERR,
  IdentityCensusError,
  EXTERNAL_KEY_RULES,
  PLATFORMS_WITHOUT_RULE,
  RAW_IDENTITY_FIELDS,
  RAW_IDENTITY_FIELD_SEMANTICS,
  NON_PROFILE_ROUTE_SEGMENTS,
  ARTIST_GROUPING_NORMALIZATION,
  ARTIST_AMBIGUITY,
  TOMBSTONE_PRESENCE,
  UNRESOLVED_REASONS,
  MATCH_CLASS,
  DECISION,
  normalizationTableRows,
  artistGroupingKey,
  deriveIdentity,
  censusAccounts,
  convergeIdentities,
  assertEveryMappingRowIsDeviceTagged,
  buildReport,
  renderJsonReport,
  renderHumanSummary,
} = census;

const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'identity-census');
const readFixture = name => JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8'));

const DATASET = readFixture('accounts-dataset.json');
const INSTALL_MAP = readFixture('device-install-map.json');
const TOMBSTONES = readFixture('tombstones.json');

const ORG = 'org-synthetic-alpha';
const SPOTIFY_ID = 'gFyiryX77cTr3khbHAAcUC';
const DUP_SUBJECT = `acct:spotify:artist:${SPOTIFY_ID}`;
const DUP_IDS = [
  '0f1a2b3c-1111-4aaa-9001-000000000001',
  '0f1a2b3c-1111-4aaa-9001-000000000002',
  '0f1a2b3c-1111-4aaa-9001-000000000003',
  '0f1a2b3c-1111-4aaa-9001-000000000004',
];
// Tombstoned, but STILL in accounts.json (removeAccount's crash window, or an
// id re-added under the same UUID — nothing ever clears a tombstone).
const TOMBSTONED_PRESENT_ID = '0f1a2b3c-5555-4aaa-9005-000000000010';
// Tombstoned and already REMOVED from accounts.json — the normal post-delete
// shape, and the only shape an ordinary deletion leaves behind.
const TOMBSTONED_ONLY_ID = '0f1a2b3c-5555-4aaa-9005-000000000011';

const baseOptions = () => ({
  orgId: ORG,
  installId: INSTALL_MAP.default_install_id,
  installIdByAccountId: INSTALL_MAP.by_account_id,
  tombstonedAccountIds: TOMBSTONES.accountIds,
});

const clone = value => JSON.parse(JSON.stringify(value));
const report = () => buildReport(DATASET, baseOptions());

// ---------------------------------------------------------------------------
// §1 fixture integrity
// ---------------------------------------------------------------------------

test('§1 the fixture declares itself synthetic', () => {
  for (const [name, fixture] of [['dataset', DATASET], ['install map', INSTALL_MAP], ['tombstones', TOMBSTONES]]) {
    assert.match(fixture._fixture, /SYNTHETIC/, `${name} fixture must carry the SYNTHETIC declaration`);
  }
});

test('§1 the fixture uses the REAL accounts.json shape', () => {
  // Shape verified against electron/store/accounts-store.js `_readAccountsRaw`
  // (requires `Array.isArray(parsed.accounts)` and a finite `revision`) and
  // electron/v2/write-models/accounts.js `mirrorAccountsData` (reads
  // account.id, account.name, Object.keys(account.platforms), and per-slot
  // username / pageId / externalId / url|profileUrl / enabled / label).
  assert.ok(Array.isArray(DATASET.accounts));
  assert.ok(Number.isFinite(DATASET.revision));
  const knownSlotFields = new Set(['enabled', 'label', 'username', 'pageId', 'externalId', 'url', 'profileUrl']);
  for (const account of DATASET.accounts) {
    assert.equal(typeof account.id, 'string');
    assert.equal(typeof account.name, 'string');
    assert.equal(typeof account.platforms, 'object');
    for (const key of Object.keys(account.platforms)) {
      assert.match(key, /^[a-z]+(?:_\d+)?$/, `platform key ${key} must match the compound-key grammar`);
      for (const field of Object.keys(account.platforms[key])) {
        assert.ok(knownSlotFields.has(field), `unknown slot field ${field} on ${key}`);
      }
    }
  }
  // Tombstones fixture mirrors the real `{ accountIds: [...], updatedAt }`.
  assert.ok(Array.isArray(TOMBSTONES.accountIds));
  assert.equal(typeof TOMBSTONES.updatedAt, 'number');
});

test('§1 the fixture covers the required breadth', () => {
  const c = report().census;
  assert.ok(c.counts.artists >= 2, 'at least two artists');
  assert.ok(c.counts.base_platforms >= 4, 'at least four base platforms');
  assert.ok(c.duplicate_clusters.some(x => x.local_account_count === 4), 'the four-duplicate cluster');
});

// ---------------------------------------------------------------------------
// §2 census counts
// ---------------------------------------------------------------------------

test('§2 census counts are exact', () => {
  const c = censusAccounts(DATASET, baseOptions());
  assert.deepEqual(c.counts, {
    // U3c §4.8: the lift verdict is a per-row census output. This fixture holds
    // exactly one row on a quarantine-lift platform (the youtube channel-URL
    // slot), and it is owner-gated because the fixture supplies no capture
    // evidence at all — which is the point: a lift is earned, never inherited.
    lift_recommended: 0,
    lift_owner_gated: 1,
    lift_not_applicable: 12,
    accounts: 10,
    accounts_tombstoned: 2,
    accounts_tombstoned_absent_from_dataset: 1,
    identity_rows: 13,
    resolved: 10,
    unresolved: 3,
    distinct_subject_refs: 6,
    duplicate_clusters: 2,
    artists: 6,
    base_platforms: 6,
  });
  assert.deepEqual(c.platform_counts, {
    spotify: 6, instagram: 3, tiktok: 1, youtube: 1, bluesky: 1, soundcloud: 1,
  });
  assert.equal(c.dataset_revision, 47);
  assert.equal(c.org_id, ORG);
});

test('§2 census refuses an unscoped run and a wrong-shaped dataset', () => {
  assert.throws(() => censusAccounts(DATASET, {}), e => e.code === ERR.ORG_ID_REQUIRED);
  assert.throws(() => censusAccounts(DATASET, { orgId: '  ' }), e => e.code === ERR.ORG_ID_REQUIRED);
  assert.throws(() => censusAccounts({ accounts: 'nope' }, { orgId: ORG }), e => e.code === ERR.DATASET_SHAPE);
  assert.throws(() => censusAccounts(null, { orgId: ORG }), e => e.code === ERR.DATASET_SHAPE);
});

test('§2 duplicate local account ids are a corrupt dataset and are REFUSED', () => {
  // ROUND-2 F2, the reviewer's exact repro. Two rows sharing one id, each
  // carrying a DIFFERENT Spotify identity. Accepting it would union both
  // identities through the single `acct#dup` node of the component graph, so
  // the display-name-only guard would not fire and two distinct artists would
  // be silently parented to one proposed artist. accounts.json ids are unique
  // by construction (electron/store/accounts-store.js:92-94 — `addAccount`
  // throws on a colliding id), so a duplicate is corruption, not a merge
  // question: the census refuses the whole report.
  const corrupt = {
    revision: 1,
    accounts: [
      { id: 'dup', name: 'Same Name', platforms: { spotify: { externalId: '1AbCdEfGhIjKlMnOpQrStU' } } },
      { id: 'dup', name: 'Same Name', platforms: { spotify_2: { externalId: '2ZyXwVuTsRqPoNmLkJiHgF' } } },
    ],
  };
  assert.throws(
    () => buildReport(corrupt, { orgId: 'org', installId: 'install-1' }),
    (e) => {
      assert.ok(e instanceof IdentityCensusError);
      assert.equal(e.code, ERR.DATASET_DUPLICATE_ACCOUNT_ID);
      assert.equal(e.code, 'E_DATASET_DUPLICATE_ACCOUNT_ID');
      assert.deepEqual(e.detail, { duplicate_account_ids: ['dup'] });
      return true;
    },
    'a duplicated account id must refuse the report, never propose from it',
  );
  // The refusal is in the census itself, so no caller can reach convergence.
  assert.throws(() => censusAccounts(corrupt, { orgId: ORG }),
    e => e.code === ERR.DATASET_DUPLICATE_ACCOUNT_ID);
  // Every duplicated id is named, once, sorted — a reviewer gets the whole list.
  assert.throws(
    () => censusAccounts({
      revision: 1,
      accounts: [{ id: 'b' }, { id: 'a' }, { id: 'b' }, { id: 'a' }, { id: 'c' }],
    }, { orgId: ORG }),
    e => {
      assert.deepEqual(e.detail.duplicate_account_ids, ['a', 'b']);
      return true;
    },
  );
  // Distinct ids are untouched, and rows with no id at all are still skipped
  // rather than colliding with each other on a missing key.
  assert.doesNotThrow(() => censusAccounts({
    revision: 1,
    accounts: [{ id: 'a' }, { id: 'b' }, { name: 'no id' }, null, { name: 'also no id' }],
  }, { orgId: ORG }));
  assert.equal(censusAccounts(DATASET, baseOptions()).counts.accounts, 10);
});

test('§2 artist grouping folds case and whitespace only', () => {
  assert.deepEqual(ARTIST_GROUPING_NORMALIZATION, ['trim', 'collapse_internal_whitespace', 'lowercase']);
  assert.equal(artistGroupingKey('Delia  Kadence '), 'delia kadence');
  assert.equal(artistGroupingKey('delia kadence'), 'delia kadence');
  // A different NAME is a different group — that is what makes §6's fuzzy case
  // a question for the owner rather than a normalization detail.
  assert.notEqual(artistGroupingKey('Maxwell Ordinary'), artistGroupingKey('Max Ordinary'));
});

// ---------------------------------------------------------------------------
// §3 the normalization table is PINNED
// ---------------------------------------------------------------------------

test('§3 normalization table rows are pinned verbatim, fields included', () => {
  // `authorized_fields` is part of the rule, not a footnote: a rule that says
  // "username lowercased" authorizes a username and a profile URL and nothing
  // else, and the table has to say so where a reviewer reads it.
  assert.deepEqual(normalizationTableRows(), [
    {
      // U3c / OG-1. `fbid:` is the CLAIM-NEUTRAL prefix (director amendment
      // D-U3C-1): every captured facebook id came from `fb://profile/`
      // app-link markers and may be app-scoped, so a prefix asserting
      // Page-ness would assert what no evidence proves — in the key that is
      // also the tombstone/dedup join key.
      base_platform: 'facebook',
      form: 'fbid:<numeric>',
      provenance: 'PROVISIONAL_LOCAL',
      rule_text: 'numeric facebook identifier, bare, verbatim; the vanity handle is NEVER an identity input',
      authorized_fields: ['externalId', 'pageId'],
      unauthorized_fields: ['username', 'url', 'profileUrl'],
    },
    {
      base_platform: 'instagram',
      form: 'user:<username>',
      provenance: 'CONTRACT_7_2_1',
      rule_text: 'username lowercased; strip `@`, parse `instagram.com/<u>`',
      authorized_fields: ['username', 'url', 'profileUrl'],
      unauthorized_fields: ['externalId', 'pageId'],
    },
    {
      base_platform: 'soundcloud',
      form: 'user:<slug>',
      provenance: 'PROVISIONAL_LOCAL',
      rule_text: 'slug lowercased; parse `soundcloud.com/<slug>`',
      authorized_fields: ['username', 'url', 'profileUrl'],
      unauthorized_fields: ['externalId', 'pageId'],
    },
    {
      base_platform: 'spotify',
      form: 'artist:<id>',
      provenance: 'CONTRACT_7_2_1',
      rule_text: '22-char id from `open.spotify.com/artist/<id>`, `spotify:artist:<id>`, or bare id',
      // "or bare id" is an explicit id form, so an opaque id field IS
      // authorized here — and the base62 id is never case-folded.
      authorized_fields: ['externalId', 'url', 'profileUrl', 'pageId'],
      unauthorized_fields: ['username'],
    },
    {
      base_platform: 'tiktok',
      form: 'user:<username>',
      provenance: 'CONTRACT_7_2_1',
      rule_text: 'username lowercased; strip `@`, parse `tiktok.com/@<u>`',
      authorized_fields: ['username', 'url', 'profileUrl'],
      unauthorized_fields: ['externalId', 'pageId'],
    },
    {
      // U3c / OG-1c RATIFIED: `user_id:` and not `user:`. `user:` is already
      // the LOGIN-derived form on four platforms, and a Twitch login is
      // recyclable to a different human.
      base_platform: 'twitch',
      form: 'user_id:<numeric>',
      provenance: 'PROVISIONAL_LOCAL',
      rule_text: 'numeric Helix user id, bare, verbatim; the login is NEVER an identity input',
      authorized_fields: ['externalId', 'pageId'],
      unauthorized_fields: ['username', 'url', 'profileUrl'],
    },
    {
      // OG-3: `| user:<handle>` is GONE from the form, the rule text and
      // `derive.handle`. A released YouTube handle is re-selectable by another
      // channel, so `username` is no longer an authorized field here.
      base_platform: 'youtube',
      form: 'channel:<UC-id>',
      provenance: 'PROVISIONAL_LOCAL',
      rule_text: 'UC-prefixed 24-char channel id from `youtube.com/channel/<id>` or bare; NO handle form is admitted',
      authorized_fields: ['externalId', 'url', 'profileUrl', 'pageId'],
      unauthorized_fields: ['username'],
    },
    {
      // OG-2 SEPARATE: its own base platform and its own rule. Folding onto
      // `youtube` would assert a Topic channel and an artist's main channel
      // are one identity — an unprovable over-merge.
      base_platform: 'youtubemusic',
      form: 'channel:<UC-id>',
      provenance: 'PROVISIONAL_LOCAL',
      rule_text: 'UC-prefixed 24-char channel id from `music.youtube.com/channel/<id>`, `youtube.com/channel/<id>`, or bare; NO handle form exists',
      authorized_fields: ['externalId', 'url', 'profileUrl', 'pageId'],
      unauthorized_fields: ['username'],
    },
  ]);
});

test('§3 field semantics are pinned, and no handle rule authorizes an opaque id', () => {
  assert.deepEqual(RAW_IDENTITY_FIELD_SEMANTICS, {
    externalId: 'opaque_platform_id',
    username: 'handle',
    url: 'profile_url',
    profileUrl: 'profile_url',
    pageId: 'opaque_platform_id',
  });
  // The rules whose quoted text is "username lowercased …" must not authorize
  // an opaque id field, because lowercasing an opaque id can collapse two
  // distinct external identities and that failure has no repair path.
  for (const platform of ['instagram', 'tiktok', 'soundcloud']) {
    assert.equal(EXTERNAL_KEY_RULES[platform].derive.opaque_platform_id, null,
      `${platform}'s quoted rule documents no id form`);
  }
  // Spotify's quoted rule does document one ("or bare id"), so it does.
  assert.equal(typeof EXTERNAL_KEY_RULES.spotify.derive.opaque_platform_id, 'function');
  assert.equal(EXTERNAL_KEY_RULES.spotify.derive.handle, null);
});

test('§3 only the three contract-quoted rows claim contract provenance', () => {
  const contractRows = normalizationTableRows()
    .filter(r => r.provenance === 'CONTRACT_7_2_1')
    .map(r => r.base_platform);
  // These are the only §7.2.1 rows quoted verbatim anywhere in the repo:
  // spotify in docs/alpha/ALIGN-1-DECISION-DOSSIER.md L491-492, and all three
  // under the "Quoted rows" header of
  // docs/alpha/verification/evidence-2026-08-01/align1-probe.mjs L325-331.
  // Adding a row to this list is a claim about the FROZEN table and needs the
  // contract text, which is not in this repository.
  assert.deepEqual(contractRows, ['instagram', 'spotify', 'tiktok']);
  // U3c adds three rules and NONE of them claims the frozen table. The
  // contract §7.2.1 text is still absent from this repository, so every new
  // row is a local reading pinned by test.
  assert.deepEqual(
    normalizationTableRows().filter(r => r.provenance === 'PROVISIONAL_LOCAL').map(r => r.base_platform),
    ['facebook', 'soundcloud', 'twitch', 'youtube', 'youtubemusic'],
  );
});

test('§3 platforms with no rule are named, not silently absent', () => {
  // U3c: facebook, twitch and youtubemusic left this list by gaining rules.
  // `PLATFORMS_WITHOUT_RULE` is derived from `EXTERNAL_KEY_RULES`, not
  // hand-listed, so the two facts cannot drift apart.
  assert.deepEqual(PLATFORMS_WITHOUT_RULE, ['bluesky', 'twitter']);
  for (const platform of PLATFORMS_WITHOUT_RULE) {
    assert.ok(!Object.prototype.hasOwnProperty.call(EXTERNAL_KEY_RULES, platform));
  }
});

test('§3 raw-identity field precedence is pinned', () => {
  // Field names come from electron/v2/write-models/accounts.js mirrorAccountsData.
  assert.deepEqual(RAW_IDENTITY_FIELDS, ['externalId', 'username', 'url', 'profileUrl', 'pageId']);
});

// ---------------------------------------------------------------------------
// §4 normalization behavior
// ---------------------------------------------------------------------------

const spotifyKey = raw => deriveIdentity('acc', 'A', 'spotify', { url: raw }).external_key;

test('§4 all four Spotify surface forms normalize to one external key', () => {
  assert.equal(spotifyKey(`https://open.spotify.com/artist/${SPOTIFY_ID}?si=xyz`), `artist:${SPOTIFY_ID}`);
  assert.equal(spotifyKey(`https://open.spotify.com/artist/${SPOTIFY_ID}/`), `artist:${SPOTIFY_ID}`);
  assert.equal(spotifyKey(`HTTPS://Open.Spotify.Com/Artist/${SPOTIFY_ID}`), `artist:${SPOTIFY_ID}`);
  assert.equal(spotifyKey(`spotify:artist:${SPOTIFY_ID}`), `artist:${SPOTIFY_ID}`);
  assert.equal(spotifyKey(`  ${SPOTIFY_ID}  `), `artist:${SPOTIFY_ID}`);
});

test('§4 the Spotify base62 id is NEVER case-folded', () => {
  // Case-folding the id would collide two genuinely distinct artists into one
  // cloud identity — the precise failure this unit exists to prevent.
  const lowered = SPOTIFY_ID.toLowerCase();
  assert.notEqual(lowered, SPOTIFY_ID);
  assert.notEqual(spotifyKey(lowered), spotifyKey(SPOTIFY_ID));
});

test('§4 Instagram handle forms converge; unknown URLs do not', () => {
  const ig = raw => deriveIdentity('acc', 'A', 'instagram', { username: raw }).external_key;
  assert.equal(ig('@MaxOrdinary'), 'user:maxordinary');
  assert.equal(ig('maxordinary'), 'user:maxordinary');
  assert.equal(ig('https://instagram.com/maxordinary/'), 'user:maxordinary');
  assert.equal(ig('https://www.instagram.com/MaxOrdinary?hl=en'), 'user:maxordinary');
  // A permalink is not an account handle. Guessing here mints a fake identity.
  assert.equal(ig('https://instagram.com/p/CxYz123/'), null);
  assert.equal(ig('https://lnk.to/maxordinary'), null);
});

test('§4 evidence records which field matched and what was applied', () => {
  const row = deriveIdentity('acc', 'A', 'spotify_2', { url: `https://open.spotify.com/artist/${SPOTIFY_ID}/` });
  assert.equal(row.evidence.matched_field, 'url');
  assert.equal(row.evidence.rule_provenance, 'CONTRACT_7_2_1');
  assert.deepEqual(row.evidence.normalization_steps, [
    'strip_trailing_slash',
    'parse_open_spotify_artist_url_case_insensitive_scaffolding',
    'emit_artist_form',
  ]);
  // platform_key is a device-local config-slot label and is NOT in identity
  // (contract §7.2, quoted in ALIGN-1-DECISION-DOSSIER.md L187).
  assert.equal(row.platform_key, 'spotify_2');
  assert.equal(row.base_platform, 'spotify');
  assert.equal(row.subject_ref, `acct:spotify:artist:${SPOTIFY_ID}`);
});

// ---------------------------------------------------------------------------
// §4b FIELD SEMANTICS — an opaque id is not a username (round-1 F1)
// ---------------------------------------------------------------------------

test('§4b an opaque TikTok externalId is NEVER folded into a username identity', () => {
  // The real repository stores `openid-…` values in TikTok's externalId
  // (tests/connections-compound-platform.test.js:86-94). The quoted TikTok row
  // authorizes a username and a profile URL and documents no id form, so an
  // externalId must not be lowercased as if it were a handle: two opaque ids
  // differing only in case are two identities until the contract says otherwise.
  const upper = deriveIdentity('a', 'A', 'tiktok', { externalId: 'OpenIDCaseX' });
  const lower = deriveIdentity('b', 'B', 'tiktok', { externalId: 'openidcasex' });
  assert.equal(upper.resolved, false);
  assert.equal(lower.resolved, false);
  assert.equal(upper.unresolved_reason, UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD);
  assert.notEqual(upper.subject_ref, lower.subject_ref, 'the two opaque ids must NOT converge');
  assert.equal(upper.subject_ref, 'local:a');
  assert.equal(upper.sync_eligibility, 'local_only');
  // The realistic shape too.
  assert.equal(deriveIdentity('c', 'C', 'tiktok_2', { externalId: 'openid-secondary' }).resolved, false);
  // The refusal is legible: the declined field is named, with its semantic.
  assert.deepEqual(upper.unauthorized_candidate_fields,
    [{ field: 'externalId', field_semantic: 'opaque_platform_id' }]);
  assert.deepEqual(upper.authorized_candidate_fields, []);
});

test('§4b an authorized field on the same slot still resolves', () => {
  // Refusing the opaque field does not blind the census: a username on the same
  // slot is authorized and wins, and the opaque id is recorded as declined.
  const row = deriveIdentity('a', 'A', 'tiktok', { externalId: 'openid-primary', username: '@MaxOrdinary' });
  assert.equal(row.subject_ref, 'acct:tiktok:user:maxordinary');
  assert.equal(row.evidence.matched_field, 'username');
  assert.equal(row.evidence.matched_field_semantic, 'handle');
  assert.deepEqual(row.unauthorized_candidate_fields,
    [{ field: 'externalId', field_semantic: 'opaque_platform_id' }]);
});

test('§4b an Instagram pageId is an opaque id, not a handle', () => {
  const row = deriveIdentity('a', 'A', 'instagram', { pageId: '17841400000000000' });
  assert.equal(row.resolved, false);
  assert.equal(row.unresolved_reason, UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD);
  // And two page ids differing only in case never meet.
  assert.notEqual(
    deriveIdentity('a', 'A', 'instagram', { pageId: 'PageAbc' }).subject_ref,
    deriveIdentity('b', 'B', 'instagram', { pageId: 'pageabc' }).subject_ref,
  );
});

test('§4b Spotify DOES authorize an opaque id — its rule says "or bare id"', () => {
  // The asymmetry is the point: authorization follows the quoted rule text, not
  // a blanket policy. Spotify's id is also never case-folded, so authorizing it
  // cannot collapse two artists.
  const row = deriveIdentity('a', 'A', 'spotify', { externalId: SPOTIFY_ID });
  assert.equal(row.subject_ref, `acct:spotify:artist:${SPOTIFY_ID}`);
  assert.equal(row.evidence.matched_field_semantic, 'opaque_platform_id');
  assert.ok(row.evidence.normalization_steps.includes('accept_opaque_id_verbatim'));
  assert.notEqual(
    deriveIdentity('a', 'A', 'spotify', { externalId: SPOTIFY_ID }).subject_ref,
    deriveIdentity('b', 'B', 'spotify', { externalId: SPOTIFY_ID.toLowerCase() }).subject_ref,
  );
  // A Spotify `username` is NOT authorized: the quoted row documents no such form.
  assert.equal(deriveIdentity('a', 'A', 'spotify', { username: SPOTIFY_ID }).unresolved_reason,
    UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD);
});

test('§4b a YouTube opaque id may take only the case-preserving channel branch', () => {
  assert.equal(deriveIdentity('a', 'A', 'youtube', { externalId: 'UCq7Lm2Xv8Bd4Rn0Ts6Yh3Wk' }).external_key,
    'channel:UCq7Lm2Xv8Bd4Rn0Ts6Yh3Wk');
  // The lowercasing @handle branch is closed to an opaque field.
  const handleish = deriveIdentity('a', 'A', 'youtube', { externalId: '@SomeHandle' });
  assert.equal(handleish.resolved, false);
  assert.equal(handleish.unresolved_reason, UNRESOLVED_REASONS.UNPARSEABLE_EXTERNAL_IDENTITY);
  // OG-3: the same value in `username` no longer resolves either. The handle
  // branch is deleted, so a handle-shaped field is not an authorized KIND for
  // youtube at all and the row goes unresolved with a typed reason.
  const usernameHandle = deriveIdentity('a', 'A', 'youtube', { username: '@SomeHandle' });
  assert.equal(usernameHandle.resolved, false);
  assert.equal(usernameHandle.external_key, null);
  assert.equal(usernameHandle.unresolved_reason, UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD);
});

// ---------------------------------------------------------------------------
// §4c URL RULES ARE THE QUOTED URL RULES (round-1 F3)
// ---------------------------------------------------------------------------

test('§4c the TikTok URL rule requires the `@` the quoted row states', () => {
  const tt = raw => deriveIdentity('c', 'Same', 'tiktok', { url: raw });
  assert.equal(tt('https://www.tiktok.com/@maxordinary').subject_ref, 'acct:tiktok:user:maxordinary');
  assert.equal(tt('https://www.tiktok.com/@MaxOrdinary/').subject_ref, 'acct:tiktok:user:maxordinary');
  // Reserved / non-profile routes are NOT accounts. Resolving `/login` hands
  // every account that carries it one shared false identity.
  for (const route of [
    'https://www.tiktok.com/login',
    'https://www.tiktok.com/explore',
    'https://tiktok.com/foryou',
    'https://www.tiktok.com/maxordinary',
  ]) {
    const row = tt(route);
    assert.equal(row.resolved, false, `${route} must not resolve`);
    assert.equal(row.subject_ref, 'local:c');
    assert.equal(row.sync_eligibility, 'local_only');
  }
  // Two accounts both holding /login therefore stay two local identities.
  assert.notEqual(
    deriveIdentity('x', 'X', 'tiktok', { url: 'https://www.tiktok.com/login' }).subject_ref,
    deriveIdentity('y', 'Y', 'tiktok', { url: 'https://www.tiktok.com/login' }).subject_ref,
  );
});

test('§4c a non-profile route in a handle URL is refused, a real handle is not', () => {
  // Fail-closed narrowing: it can only move a row to unresolved.
  assert.ok(NON_PROFILE_ROUTE_SEGMENTS.includes('explore'));
  assert.equal(deriveIdentity('a', 'A', 'instagram', { url: 'https://instagram.com/explore' }).resolved, false);
  assert.equal(deriveIdentity('a', 'A', 'soundcloud', { url: 'https://soundcloud.com/tracks' }).resolved, false);
  assert.equal(deriveIdentity('a', 'A', 'instagram', { url: 'https://instagram.com/maxordinary' }).external_key,
    'user:maxordinary');
  // A `username` field is an operator statement about a handle, not a route, so
  // the narrowing does not touch it.
  assert.equal(deriveIdentity('a', 'A', 'instagram', { username: 'explore' }).external_key, 'user:explore');
});

test('§4c S2-P5-F1: a YouTube channel-URL id is case-sensitive — a lowercased twin must not resolve', () => {
  // R3-1 HIGH (docs/alpha/verification/stage2/S2-P5-RESIDUAL-DOSSIER.md). The
  // channel-branch regex carried a terminal `/i`, so it matched the captured
  // id case-insensitively while the declared PROVISIONAL_LOCAL format
  // (`^UC[A-Za-z0-9_-]{22}$`) is case-sensitive by design ("strictly narrower
  // so error can only cost under-merges"). A lowercase `uc…` id was admitted
  // as a resolved-but-invalid identity — an over-merge against that principle.
  const canonical = 'UCq7Lm2Xv8Bd4Rn0Ts6Yh3Wk';
  const lowerTwin = canonical.toLowerCase();
  assert.notEqual(lowerTwin, canonical);

  // The genuinely valid, correctly-cased id still resolves normally — the fix
  // must not narrow the format itself, only close the case-insensitive gap.
  const valid = deriveIdentity('a', 'A', 'youtube', { url: `https://www.youtube.com/channel/${canonical}` });
  assert.equal(valid.resolved, true);
  assert.equal(valid.external_key, `channel:${canonical}`);

  // The all-lowercase twin of that same id, via the same URL form, must NOT
  // resolve — it fails the case-sensitive PROVISIONAL_LOCAL format and falls
  // to local_only, exactly like every other refused shape in this module.
  const twinRow = deriveIdentity('b', 'B', 'youtube', { url: `https://www.youtube.com/channel/${lowerTwin}` });
  assert.equal(twinRow.resolved, false, 'a case-folded channel id must not resolve');
  assert.equal(twinRow.subject_ref, 'local:b');
  assert.equal(twinRow.sync_eligibility, 'local_only');
  assert.notEqual(twinRow.subject_ref, valid.subject_ref);

  // The `handle` field takes the same branch and must refuse identically.
  const twinHandleRow = deriveIdentity('c', 'C', 'youtube', { handle: lowerTwin });
  assert.equal(twinHandleRow.resolved, false);
  assert.equal(twinHandleRow.subject_ref, 'local:c');

  // The over-merge the dossier names directly: TWO different local accounts
  // both bearing the identical (invalid, case-folded) lowercase id must NOT
  // converge into one eligible PROPOSED platform identity. Each must stay its
  // own separate local_only row.
  const dataset = {
    revision: 1,
    accounts: [
      { id: 'x', name: 'X', platforms: { youtube: { url: `https://www.youtube.com/channel/${lowerTwin}` } } },
      { id: 'y', name: 'Y', platforms: { youtube: { url: `https://www.youtube.com/channel/${lowerTwin}` } } },
    ],
  };
  const c = censusAccounts(dataset, { orgId: ORG });
  const conv = convergeIdentities(c, {});
  assert.equal(
    conv.proposed_platform_accounts.some(p => p.base_platform === 'youtube'),
    false,
    'a case-folded lowercase channel id must never become an eligible PROPOSED platform identity',
  );
  const rows = c.identities.filter(r => r.base_platform === 'youtube' || r.local_account_id === 'x' || r.local_account_id === 'y');
  for (const row of rows) {
    assert.equal(row.resolved, false);
    assert.equal(row.subject_ref, `local:${row.local_account_id}`);
    assert.equal(row.sync_eligibility, 'local_only');
  }
  assert.deepEqual(rows.map(r => r.subject_ref).sort(), ['local:x', 'local:y']);
});

// ---------------------------------------------------------------------------
// §4d OPAQUE IDS ARE VERBATIM — no URL transforms at all (round-2 F1)
// ---------------------------------------------------------------------------

test('§4d an opaque id is taken verbatim: `<id>?x=1` and `<id>/` NEVER become `<id>`', () => {
  // ROUND-2 F1, the reviewer's exact three-input repro. Round 1 ran the opaque
  // field through the URL-oriented normalizer, so `strip_query_or_fragment` and
  // `strip_trailing_slash` rewrote two malformed values into the valid bare id
  // and all three converged. An opaque id is a byte string the platform
  // assigned; a value carrying a query string or a separator is a URL, a
  // truncation, or corruption, and rewriting it into a valid id is the
  // over-merge with no repair path.
  const rows = [SPOTIFY_ID, `${SPOTIFY_ID}?x=1`, `${SPOTIFY_ID}/`]
    .map((raw, i) => deriveIdentity(String(i), 'A', 'spotify', { externalId: raw }));
  assert.equal(rows[0].subject_ref, `acct:spotify:artist:${SPOTIFY_ID}`);
  assert.equal(rows[0].sync_eligibility, 'eligible');
  assert.deepEqual(rows[0].evidence.normalization_steps,
    ['strict_opaque_format_spotify_base62_22', 'accept_opaque_id_verbatim']);
  for (const row of rows.slice(1)) {
    assert.equal(row.resolved, false, `${row.evidence.raw_identity} must not resolve`);
    assert.equal(row.subject_ref, `local:${row.local_account_id}`);
    assert.equal(row.sync_eligibility, 'local_only');
    assert.equal(row.unresolved_reason, UNRESOLVED_REASONS.UNPARSEABLE_EXTERNAL_IDENTITY);
    assert.notEqual(row.subject_ref, rows[0].subject_ref);
  }
  // No url-oriented step may appear on an opaque-id derivation, ever.
  for (const row of rows) {
    for (const step of row.evidence.normalization_steps) {
      assert.ok(!/strip_query_or_fragment|strip_trailing_slash|parse_|lowercase/.test(step),
        `opaque-id derivation must not apply ${step}`);
    }
  }
  // Whitespace is the ONLY edit an opaque field gets, and it does not change
  // the id it yields.
  const padded = deriveIdentity('p', 'A', 'spotify', { externalId: `  ${SPOTIFY_ID}  ` });
  assert.equal(padded.subject_ref, `acct:spotify:artist:${SPOTIFY_ID}`);
  assert.deepEqual(padded.evidence.normalization_steps,
    ['trim_whitespace_only', 'strict_opaque_format_spotify_base62_22', 'accept_opaque_id_verbatim']);
  // The same rule on YouTube's opaque field: bare channel id only.
  const yt = 'UCq7Lm2Xv8Bd4Rn0Ts6Yh3Wk';
  assert.equal(deriveIdentity('y', 'A', 'youtube', { externalId: yt }).external_key, `channel:${yt}`);
  for (const bad of [`${yt}?x=1`, `${yt}/`, `https://www.youtube.com/channel/${yt}`, `${yt}extra`, 'UCshort']) {
    const row = deriveIdentity('y', 'A', 'youtube', { externalId: bad });
    assert.equal(row.resolved, false, `${bad} must not resolve as an opaque id`);
    assert.notEqual(row.subject_ref, `acct:youtube:channel:${yt}`);
  }
  // A profile URL field is a different semantic and still parses URLs — the
  // refusal above is about what an OPAQUE field means, not about URLs.
  assert.equal(deriveIdentity('u', 'A', 'spotify', { url: `https://open.spotify.com/artist/${SPOTIFY_ID}/` }).external_key,
    `artist:${SPOTIFY_ID}`);
});

test('§4d the opaque-id formats are pinned, and the provisional one says so', () => {
  assert.equal(census.OPAQUE_ID_STRUCTURAL_FLOOR.source, '^[A-Za-z0-9_-]+$');
  const rows = census.opaqueIdFormatRows();
  assert.deepEqual(rows.map(r => r.base_platform),
    ['facebook', 'spotify', 'twitch', 'youtube', 'youtubemusic']);
  // The three U3c formats: each strictly narrower than the structural floor,
  // each PROVISIONAL_LOCAL with an honest source, none claiming the contract.
  const fb = rows.find(r => r.base_platform === 'facebook');
  assert.equal(fb.external_key_form, 'fbid:<numeric>');
  assert.equal(fb.accepted_format, '^[0-9]{5,25}$');
  assert.equal(fb.format_provenance, 'PROVISIONAL_LOCAL');
  assert.equal(fb.format_provisional, true);
  assert.match(fb.format_source, /CLAIM-NEUTRAL/);
  const tw = rows.find(r => r.base_platform === 'twitch');
  assert.equal(tw.external_key_form, 'user_id:<numeric>');
  assert.equal(tw.accepted_format, '^[0-9]{1,20}$');
  assert.equal(tw.format_provenance, 'PROVISIONAL_LOCAL');
  assert.equal(tw.format_provisional, true);
  const ytm = rows.find(r => r.base_platform === 'youtubemusic');
  assert.equal(ytm.external_key_form, 'channel:<UC-id>');
  assert.equal(ytm.accepted_format, '^UC[A-Za-z0-9_-]{22}$');
  assert.equal(ytm.format_provenance, 'PROVISIONAL_LOCAL');
  assert.equal(ytm.format_provisional, true);
  const spotify = rows.find(r => r.base_platform === 'spotify');
  assert.equal(spotify.accepted_format, '^[A-Za-z0-9]{22}$');
  assert.equal(spotify.format_provenance, 'CONTRACT_7_2_1');
  assert.equal(spotify.format_provisional, false,
    'the quoted spotify row states "22-char id" itself, so the format is not an assumption');
  const youtube = rows.find(r => r.base_platform === 'youtube');
  assert.equal(youtube.accepted_format, '^UC[A-Za-z0-9_-]{22}$');
  assert.equal(youtube.format_provenance, 'PROVISIONAL_LOCAL');
  assert.equal(youtube.format_provisional, true,
    'no authoritative YouTube channel-id format is carried in this repo');
  assert.match(youtube.format_source, /PROVISIONAL ASSUMPTION/);
  // A provisional format may only ever be NARROWER than the structural floor:
  // an assumption is allowed to refuse more, never to admit more.
  for (const row of rows) {
    const platform = row.base_platform;
    const derive = EXTERNAL_KEY_RULES[platform].derive.opaque_platform_id;
    for (const value of ['a/b', 'a?b', 'a#b', 'a b', 'a.b', 'a:b', '']) {
      assert.equal(derive(value), null, `${platform} must refuse ${JSON.stringify(value)}`);
      assert.equal(census.OPAQUE_ID_STRUCTURAL_FLOOR.test(value), false);
    }
  }
  // Every format is carried into the report, where a reviewer reads it.
  const table = report().normalization_table;
  assert.deepEqual(table.opaque_id_formats, rows);
  assert.equal(table.opaque_id_structural_floor, '^[A-Za-z0-9_-]+$');
  assert.match(table.opaque_id_note, /NO url-oriented transform/);
});

test('§4 the four unresolved reasons are distinguished', () => {
  assert.equal(deriveIdentity('a', 'A', 'bluesky', { username: 'x.bsky.social' }).unresolved_reason,
    UNRESOLVED_REASONS.NO_RULE_FOR_PLATFORM);
  assert.equal(deriveIdentity('a', 'A', 'instagram', { label: 'unlinked' }).unresolved_reason,
    UNRESOLVED_REASONS.NO_EXTERNAL_IDENTITY);
  assert.equal(deriveIdentity('a', 'A', 'soundcloud', { url: 'https://soundcloud.com/tracks/1/stats' }).unresolved_reason,
    UNRESOLVED_REASONS.UNPARSEABLE_EXTERNAL_IDENTITY);
  assert.equal(deriveIdentity('a', 'A', 'instagram', { externalId: 'opaque-ig-id' }).unresolved_reason,
    UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD);
  for (const row of [
    deriveIdentity('a', 'A', 'bluesky', { username: 'x.bsky.social' }),
    deriveIdentity('a', 'A', 'instagram', {}),
  ]) {
    assert.equal(row.resolved, false);
    assert.equal(row.subject_ref, 'local:a');
    assert.equal(row.sync_eligibility, 'local_only');
  }
});

// ---------------------------------------------------------------------------
// §5 duplicate detection
// ---------------------------------------------------------------------------

test('§5 duplicate detection catches all four local UUIDs', () => {
  const c = censusAccounts(DATASET, baseOptions());
  const cluster = c.duplicate_clusters.find(x => x.subject_ref === DUP_SUBJECT);
  assert.ok(cluster, 'the four-duplicate cluster must be detected');
  assert.equal(cluster.local_account_count, 4);
  assert.deepEqual(cluster.local_account_ids, DUP_IDS);
  // All four surface forms and both config slots are recorded as evidence.
  assert.equal(cluster.raw_identity_variants.length, 4);
  assert.deepEqual(cluster.platform_key_variants, ['spotify', 'spotify_2']);
  assert.deepEqual(cluster.artist_grouping_keys, ['delia kadence']);
});

test('§5 the renamed-artist pair is also detected as a duplicate cluster', () => {
  const c = censusAccounts(DATASET, baseOptions());
  const cluster = c.duplicate_clusters.find(x => x.subject_ref === 'acct:instagram:user:maxordinary');
  assert.ok(cluster);
  assert.equal(cluster.local_account_count, 2);
  assert.deepEqual(cluster.artist_grouping_keys, ['max ordinary', 'maxwell ordinary']);
});

test('§5 two slots on ONE account are not a duplicate identity', () => {
  const single = {
    revision: 1,
    accounts: [{
      id: 'solo',
      name: 'Solo',
      platforms: {
        spotify: { url: `https://open.spotify.com/artist/${SPOTIFY_ID}` },
        spotify_2: { externalId: SPOTIFY_ID },
      },
    }],
  };
  const c = censusAccounts(single, { orgId: ORG });
  assert.equal(c.counts.identity_rows, 2);
  assert.equal(c.counts.distinct_subject_refs, 1);
  assert.equal(c.duplicate_clusters.length, 0, 'one account holding one identity twice is not a duplicate ACCOUNT');
});

// ---------------------------------------------------------------------------
// §6 convergence classes
// ---------------------------------------------------------------------------

test('§6 exact class: agreeing artist + one external key', () => {
  const r = report();
  const pa = r.convergence.proposed_platform_accounts.find(p => p.subject_ref === DUP_SUBJECT);
  assert.equal(pa.match_class, MATCH_CLASS.EXACT);
  assert.equal(pa.decision, DECISION.PROPOSED);
  assert.equal(pa.requires_owner_approval, false);
  assert.equal(pa.proposed_artist_ref, `proposed-artist:${ORG}:delia kadence`);
  assert.equal(pa.ambiguity_reason, null);
});

test('§6 fuzzy class: one external key, disagreeing artist names', () => {
  const r = report();
  const pa = r.convergence.proposed_platform_accounts
    .find(p => p.subject_ref === 'acct:instagram:user:maxordinary');
  assert.equal(pa.match_class, MATCH_CLASS.FUZZY);
  assert.equal(pa.decision, DECISION.FOR_OWNER_APPROVAL);
  assert.equal(pa.requires_owner_approval, true);
  assert.deepEqual(pa.artist_name_variants, ['Max Ordinary', 'Maxwell Ordinary']);
  assert.ok(pa.ambiguity_reason);
  assert.equal(r.convergence.counts.fuzzy_platform_accounts, 1);
  assert.equal(r.convergence.counts.exact_platform_accounts, 5);
});

test('§6 unresolved class: marked local_only, never guessed', () => {
  const r = report();
  assert.equal(r.convergence.unresolved.length, 3);
  assert.deepEqual(r.convergence.unresolved.map(u => u.unresolved_reason).sort(), [
    UNRESOLVED_REASONS.NO_EXTERNAL_IDENTITY,
    UNRESOLVED_REASONS.NO_RULE_FOR_PLATFORM,
    UNRESOLVED_REASONS.UNPARSEABLE_EXTERNAL_IDENTITY,
  ].sort());
  for (const row of r.convergence.unresolved) {
    assert.equal(row.match_class, MATCH_CLASS.UNRESOLVED);
    assert.equal(row.decision, DECISION.MARKED);
    assert.equal(row.sync_eligibility, 'local_only');
    assert.match(row.subject_ref, /^local:/);
    assert.equal(row.proposed_platform_account_ref, null, 'an unconvergeable identity gets NO cloud mapping');
    assert.equal(row.proposed_artist_ref, null);
  }
  // No unresolved local account leaked into the mapping rows.
  const unresolvedIds = new Set(r.convergence.unresolved.map(u => `${u.local_account_id}/${u.platform_key}`));
  for (const m of r.convergence.mappings) {
    assert.ok(!unresolvedIds.has(`${m.local_account_id}/${m.platform_key}`));
  }
});

// ---------------------------------------------------------------------------
// §7 the four-duplicate cluster converges to ONE proposed identity
// ---------------------------------------------------------------------------

test('§7 four local UUIDs → exactly ONE proposed cloud identity', () => {
  const r = report();
  const matches = r.convergence.proposed_platform_accounts.filter(p => p.subject_ref === DUP_SUBJECT);
  assert.equal(matches.length, 1, 'exactly one proposed platform account for the cluster');
  assert.deepEqual(matches[0].local_account_ids, DUP_IDS);
  const artists = r.convergence.proposed_artists
    .filter(a => a.proposed_platform_account_refs.includes(matches[0].proposed_platform_account_ref));
  assert.equal(artists.length, 1, 'exactly one proposed cloud artist');
  assert.deepEqual(artists[0].name_variants, ['Delia  Kadence ', 'Delia Kadence', 'delia kadence']);
  assert.deepEqual(r.summary.four_duplicate_clusters, [{
    subject_ref: DUP_SUBJECT,
    local_account_count: 4,
    local_account_ids: DUP_IDS,
  }]);
});

test('§7 the cluster yields four device-tagged mapping rows', () => {
  const r = report();
  const rows = r.convergence.mappings.filter(m => m.subject_ref === DUP_SUBJECT);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(m => m.local_account_id), DUP_IDS);
  for (const row of rows) {
    assert.equal(typeof row.install_id, 'string');
    assert.notEqual(row.install_id.trim(), '');
    assert.equal(row.match_class, MATCH_CLASS.EXACT);
    assert.deepEqual(row.evidence.matched_keys, ['org_id', 'base_platform', 'external_key']);
    assert.equal(row.evidence.platform_key_excluded_from_identity, true);
  }
  // The per-account install override is honoured — device tagging is per row,
  // not a single global stamp (§N.1(a): "the writing device's install_id").
  assert.deepEqual([...new Set(rows.map(m => m.install_id))].sort(),
    ['install-synthetic-aaaa-0001', 'install-synthetic-bbbb-0002']);
});

test('§7 nothing in the report is a minted cloud id', () => {
  const r = report();
  assert.equal(r.dry_run, true);
  assert.equal(r.cloud_identity_minted, false);
  assert.equal(r.writes_performed, 'none');
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const pa of r.convergence.proposed_platform_accounts) {
    assert.match(pa.proposed_platform_account_ref, /^proposed-platform-account:/);
    assert.ok(!uuid.test(pa.proposed_platform_account_ref));
  }
  for (const a of r.convergence.proposed_artists) {
    assert.match(a.proposed_artist_ref, /^proposed-artist:/);
    assert.ok(!uuid.test(a.proposed_artist_ref));
  }
});

// ---------------------------------------------------------------------------
// §8 device tagging is fail-closed
// ---------------------------------------------------------------------------

test('§8 a missing install_id refuses the whole report', () => {
  assert.throws(
    () => buildReport(DATASET, { orgId: ORG, tombstonedAccountIds: TOMBSTONES.accountIds }),
    (e) => {
      assert.ok(e instanceof IdentityCensusError);
      assert.equal(e.code, ERR.MAPPING_ROW_UNTAGGED);
      assert.equal(e.detail.untagged.length, 10, 'every mapping row is named in the refusal');
      return true;
    },
  );
});

test('§8 a single untagged row is enough to refuse', () => {
  const opts = baseOptions();
  opts.installIdByAccountId = { ...opts.installIdByAccountId, [DUP_IDS[0]]: null };
  assert.throws(() => buildReport(DATASET, opts), (e) => {
    assert.equal(e.code, ERR.MAPPING_ROW_UNTAGGED);
    assert.equal(e.detail.untagged.length, 1);
    assert.equal(e.detail.untagged[0].local_account_id, DUP_IDS[0]);
    return true;
  });
});

test('§8 blank and non-string install_ids are not tags', () => {
  for (const bad of ['', '   ', null, undefined, 0, 42, {}, []]) {
    assert.throws(
      () => assertEveryMappingRowIsDeviceTagged([{ install_id: bad, local_account_id: 'x', platform_key: 'spotify', subject_ref: 's' }]),
      e => e.code === ERR.MAPPING_ROW_UNTAGGED,
      `install_id ${JSON.stringify(bad)} must not pass as a device tag`,
    );
  }
  assert.doesNotThrow(() => assertEveryMappingRowIsDeviceTagged([{ install_id: 'install-x' }]));
});

test('§8 convergence still BUILDS untagged rows — the refusal lives in the emitter', () => {
  // Proving the guard is real: convergeIdentities produces null-tagged rows,
  // and it is buildReport's assertion that stops them reaching a report.
  const c = censusAccounts(DATASET, { orgId: ORG, tombstonedAccountIds: TOMBSTONES.accountIds });
  const conv = convergeIdentities(c, {});
  assert.equal(conv.mappings.length, 10);
  assert.ok(conv.mappings.every(m => m.install_id === null));
  assert.throws(() => assertEveryMappingRowIsDeviceTagged(conv.mappings),
    e => e.code === ERR.MAPPING_ROW_UNTAGGED);
});

// ---------------------------------------------------------------------------
// §9 ambiguous merges are never auto-merged
// ---------------------------------------------------------------------------

test('§9 a fuzzy cluster proposes NO artist and is FOR-OWNER-APPROVAL', () => {
  const r = report();
  const pa = r.convergence.proposed_platform_accounts
    .find(p => p.subject_ref === 'acct:instagram:user:maxordinary');
  assert.equal(pa.proposed_artist_ref, null,
    'picking an artist for an ambiguous cluster IS the auto-merge this unit forbids');
  const rows = r.convergence.mappings.filter(m => m.subject_ref === 'acct:instagram:user:maxordinary');
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.decision, DECISION.FOR_OWNER_APPROVAL);
    assert.equal(row.requires_owner_approval, true);
    assert.equal(row.proposed_artist_ref, null);
  }
  // No proposed cloud artist absorbed the fuzzy platform account.
  for (const artist of r.convergence.proposed_artists) {
    assert.ok(!artist.proposed_platform_account_refs.includes(pa.proposed_platform_account_ref));
  }
  assert.equal(r.summary.requires_owner_approval, 3);
});

test('§9 display-name equality alone never parents two identities to one artist', () => {
  // ROUND-1 F2. Two Spotify ids both filed under "Nova Trine", sharing no local
  // account: that may be one artist with two accounts, or two artists with one
  // name. A silent single artist would be an over-merge, and §N.1 §D/D8 says
  // there is no repair path once two identities are collapsed.
  const r = report();
  const nova = r.convergence.proposed_platform_accounts
    .filter(p => p.artist_grouping_keys.includes('nova trine'));
  assert.equal(nova.length, 2);
  for (const pa of nova) {
    assert.equal(pa.match_class, MATCH_CLASS.EXACT, 'each identity match is itself exact');
    assert.equal(pa.artist_link_decision, DECISION.FOR_OWNER_APPROVAL);
    assert.equal(pa.decision, DECISION.FOR_OWNER_APPROVAL);
    assert.equal(pa.requires_owner_approval, true);
    assert.equal(pa.proposed_artist_ref, null, 'the artist link is the owner\'s call, not a heuristic\'s');
    assert.deepEqual(pa.artist_ambiguity_codes, [ARTIST_AMBIGUITY.DISPLAY_NAME_ONLY]);
    assert.match(pa.ambiguity_reason, /display name/);
  }
  // No proposed artist absorbed either of them.
  assert.equal(r.convergence.proposed_artists.some(a => a.artist_grouping_key === 'nova trine'), false);
  for (const artist of r.convergence.proposed_artists) {
    for (const pa of nova) {
      assert.ok(!artist.proposed_platform_account_refs.includes(pa.proposed_platform_account_ref));
    }
  }
  // The mapping rows carry the same verdict.
  const rows = r.convergence.mappings.filter(m => nova.some(p => p.subject_ref === m.subject_ref));
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.requires_owner_approval, true);
    assert.equal(row.proposed_artist_ref, null);
  }
});

test('§9 identities the operator linked on ONE local account still converge', () => {
  // The other half of F2: an operator who put a TikTok slot and a YouTube slot
  // on one local account row HAS stated they belong together. Refusing that
  // would be an under-merge for its own sake, not a safety property — the rule
  // is "no join on display name ALONE", not "no join".
  const r = report();
  for (const subject of ['acct:tiktok:user:maxordinary', 'acct:youtube:channel:UCq7Lm2Xv8Bd4Rn0Ts6Yh3Wk']) {
    const pa = r.convergence.proposed_platform_accounts.find(p => p.subject_ref === subject);
    assert.equal(pa.requires_owner_approval, false, `${subject} shares local account …0005`);
    assert.equal(pa.proposed_artist_ref, `proposed-artist:${ORG}:max ordinary`);
    assert.deepEqual(pa.artist_ambiguity_codes, []);
  }
  // And the four-duplicate cluster — one external identity, four local ids —
  // is untouched by the rule.
  const dup = r.convergence.proposed_platform_accounts.find(p => p.subject_ref === DUP_SUBJECT);
  assert.equal(dup.requires_owner_approval, false);
  assert.equal(dup.proposed_artist_ref, `proposed-artist:${ORG}:delia kadence`);
});

test('§9 a blank artist name is an absent answer, never an exact empty artist', () => {
  // ROUND-1 F4. `proposed-artist:<org>:` is not an artist; it is a missing name
  // wearing a ref's clothes, and every nameless account in the org would land
  // in it.
  const blank = buildReport(
    { revision: 1, accounts: [{ id: 'c', name: '', platforms: { spotify: { externalId: SPOTIFY_ID } } }] },
    { orgId: ORG, installId: 'install-synthetic-aaaa-0001' },
  );
  const pa = blank.convergence.proposed_platform_accounts[0];
  assert.equal(pa.proposed_artist_ref, null);
  assert.equal(pa.requires_owner_approval, true);
  assert.equal(pa.decision, DECISION.FOR_OWNER_APPROVAL);
  assert.deepEqual(pa.artist_ambiguity_codes, [ARTIST_AMBIGUITY.BLANK_NAME]);
  assert.equal(blank.convergence.proposed_artists.length, 0);
  for (const m of blank.convergence.mappings) {
    assert.equal(m.proposed_artist_ref, null);
    assert.equal(m.requires_owner_approval, true);
  }
  // Whitespace-only and missing names are the same case.
  for (const name of ['   ', undefined]) {
    const r = buildReport(
      { revision: 1, accounts: [{ id: 'c', name, platforms: { spotify: { externalId: SPOTIFY_ID } } }] },
      { orgId: ORG, installId: 'install-synthetic-aaaa-0001' },
    );
    assert.equal(r.convergence.proposed_platform_accounts[0].proposed_artist_ref, null);
    assert.equal(r.convergence.proposed_artists.length, 0);
  }
  // No ref anywhere in any report ends at the org — i.e. carries an empty key.
  const refs = [
    ...report().convergence.proposed_artists.map(a => a.proposed_artist_ref),
    ...report().convergence.proposed_platform_accounts.map(p => p.proposed_artist_ref),
  ].filter(Boolean);
  for (const ref of refs) assert.ok(!ref.endsWith(':'), `${ref} must not carry an empty artist key`);
});

test('§9 no row anywhere claims auto_merge', () => {
  const r = report();
  const rows = [
    ...r.convergence.proposed_platform_accounts,
    ...r.convergence.mappings,
    ...r.convergence.unresolved,
  ];
  assert.ok(rows.length > 0);
  for (const row of rows) assert.equal(row.auto_merge, false);
});

// ---------------------------------------------------------------------------
// §10 negative controls
// ---------------------------------------------------------------------------

test('§10 identical artist names with different external ids never merge', () => {
  const r = report();
  const novaAccounts = r.convergence.proposed_platform_accounts
    .filter(p => p.artist_grouping_keys.includes('nova trine'));
  assert.equal(novaAccounts.length, 2, 'two external ids stay two platform identities');
  assert.notEqual(novaAccounts[0].external_key, novaAccounts[1].external_key);
  for (const pa of novaAccounts) assert.equal(pa.local_account_count, 1);
  // …and they are NOT parented to one artist on name equality alone. §9 owns
  // the full assertion; this is the negative control that the two platform
  // identities themselves never collapse.
  assert.notEqual(novaAccounts[0].proposed_platform_account_ref, novaAccounts[1].proposed_platform_account_ref);
  assert.equal(r.convergence.proposed_artists.some(a => a.artist_grouping_key === 'nova trine'), false);
});

test('§10 a tombstoned local account still in accounts.json is censused, never mapped', () => {
  const r = report();
  assert.ok(r.census.accounts.some(a => a.local_account_id === TOMBSTONED_PRESENT_ID && a.tombstoned === true));
  const row = r.census.excluded.find(e => e.local_account_id === TOMBSTONED_PRESENT_ID);
  assert.equal(row.reason, 'tombstoned_local_account');
  assert.equal(row.dataset_presence, TOMBSTONE_PRESENCE.PRESENT);
  assert.equal(row.account_name, 'Retired Act');
  for (const m of r.convergence.mappings) assert.notEqual(m.local_account_id, TOMBSTONED_PRESENT_ID);
  for (const u of r.convergence.unresolved) assert.notEqual(u.local_account_id, TOMBSTONED_PRESENT_ID);
  // Without the tombstone the account WOULD have produced a mapping row, so the
  // exclusion is doing work rather than describing an already-empty account.
  const withoutTombstones = buildReport(DATASET, { ...baseOptions(), tombstonedAccountIds: [] });
  assert.ok(withoutTombstones.convergence.mappings.some(m => m.local_account_id === TOMBSTONED_PRESENT_ID));
});

test('§10 a tombstone-only id — the NORMAL post-delete shape — is inventoried', () => {
  // ROUND-1 F5. electron/store/accounts-store.js `removeAccount` appends the id
  // to tombstones.json and then filters it out of accounts.json, so an ordinary
  // deletion leaves a tombstone with NO account row. A census that only reported
  // tombstones whose accounts survive would make every ordinary deletion
  // invisible — the opposite of §2.5 step 10's "deleted accounts" case.
  const r = report();
  const row = r.census.excluded.find(e => e.local_account_id === TOMBSTONED_ONLY_ID);
  assert.ok(row, 'a tombstoned id absent from accounts.json must still be censused');
  assert.equal(row.reason, 'tombstoned_local_account');
  assert.equal(row.dataset_presence, TOMBSTONE_PRESENCE.ABSENT);
  assert.equal(row.account_name, null, 'the name did not survive the delete; it is not invented');
  assert.deepEqual(r.census.excluded.map(e => e.local_account_id),
    [TOMBSTONED_PRESENT_ID, TOMBSTONED_ONLY_ID]);
  assert.equal(r.census.counts.accounts_tombstoned, 2);
  assert.equal(r.census.counts.accounts_tombstoned_absent_from_dataset, 1);
  // It is not an account and not an artist: a vanished row has no name to group.
  assert.ok(!r.census.accounts.some(a => a.local_account_id === TOMBSTONED_ONLY_ID));
  assert.ok(!r.census.artists.some(a => a.local_account_ids.includes(TOMBSTONED_ONLY_ID)));
  assert.ok(!r.census.artists.some(a => a.artist_grouping_key === ''));
  // The reviewer's exact repro: an empty dataset plus one tombstone.
  const empty = censusAccounts({ revision: 2, accounts: [] }, { orgId: ORG, tombstonedAccountIds: ['gone'] });
  assert.equal(empty.counts.accounts_tombstoned, 1);
  assert.deepEqual(empty.excluded.map(e => e.local_account_id), ['gone']);
  assert.equal(empty.excluded[0].dataset_presence, TOMBSTONE_PRESENCE.ABSENT);
});

// ---------------------------------------------------------------------------
// §11 determinism
// ---------------------------------------------------------------------------

test('§11 two runs produce byte-identical reports', () => {
  const a = renderJsonReport(buildReport(DATASET, baseOptions()));
  const b = renderJsonReport(buildReport(clone(DATASET), baseOptions()));
  assert.equal(a, b);
  assert.equal(renderHumanSummary(buildReport(DATASET, baseOptions())),
    renderHumanSummary(buildReport(DATASET, baseOptions())));
});

test('§11 input key order does not change the report', () => {
  const shuffled = clone(DATASET);
  shuffled.accounts.reverse();
  for (const account of shuffled.accounts) {
    const keys = Object.keys(account.platforms).reverse();
    const rebuilt = {};
    for (const key of keys) rebuilt[key] = account.platforms[key];
    account.platforms = rebuilt;
  }
  assert.equal(renderJsonReport(buildReport(shuffled, baseOptions())),
    renderJsonReport(buildReport(DATASET, baseOptions())));
});

test('§11 the report consults no clock', () => {
  assert.equal(buildReport(DATASET, baseOptions()).generated_at, null);
  assert.equal(buildReport(DATASET, { ...baseOptions(), generatedAt: '2026-08-02T00:00:00.000Z' }).generated_at,
    '2026-08-02T00:00:00.000Z');
  // Serialized JSON keys are sorted, so the text is stable under key insertion
  // order too.
  const text = renderJsonReport(buildReport(DATASET, baseOptions()));
  const parsed = JSON.parse(text);
  assert.deepEqual(Object.keys(parsed), Object.keys(parsed).slice().sort());
  assert.ok(text.endsWith('\n'));
});

// ---------------------------------------------------------------------------
// §12 no store import, no filesystem
// ---------------------------------------------------------------------------

const MODULE_PATH = path.join(__dirname, '..', 'src', 'shared', 'identity-census.js');
const CLI_PATH = path.join(__dirname, '..', 'scripts', 'identity-census.cjs');

function requireSpecifiers(source) {
  const found = new Set();
  const re = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(source)) !== null) found.add(m[1]);
  return [...found].sort();
}

test('§12 the census module imports exactly one thing: the platform list', () => {
  // Mirrors the stub-store-throws discipline: importing electron/store/** here
  // would make a "read-only census" capable of a write, which is a defect
  // regardless of whether any call site exercises it.
  const source = fs.readFileSync(MODULE_PATH, 'utf8');
  assert.deepEqual(requireSpecifiers(source), ['./platforms']);
  // The dependency's own closure is clean too.
  const dep = fs.readFileSync(path.join(__dirname, '..', 'src', 'shared', 'platforms.js'), 'utf8');
  assert.deepEqual(requireSpecifiers(dep), []);
});

test('§12 the census module names no store, no fs, no electron', () => {
  const source = fs.readFileSync(MODULE_PATH, 'utf8');
  for (const forbidden of ['electron/store', 'electron/v2', 'accounts-store', 'analytics-store', 'better-sqlite3']) {
    assert.ok(!source.includes(`require('${forbidden}`), `must not require ${forbidden}`);
  }
  assert.ok(!/\brequire\(\s*['"](?:node:)?fs['"]\s*\)/.test(source), 'the census module must not require fs');
  assert.ok(!/\brequire\(\s*['"](?:node:)?path['"]\s*\)/.test(source), 'the census module must not require path');
  assert.ok(!/\brequire\(\s*['"]electron['"]\s*\)/.test(source), 'the census module must not require electron');
  assert.ok(!/\bDate\.now\(|new Date\(/.test(source), 'the census module must consult no clock');
});

test('§12 the require graph loaded no store module', () => {
  const loaded = Object.keys(require.cache).map(p => p.split(path.sep).join('/'));
  const censusIndex = loaded.filter(p => p.endsWith('/src/shared/identity-census.js'));
  assert.equal(censusIndex.length, 1, 'the module under test is loaded');
  const mod = require.cache[require.resolve('../src/shared/identity-census')];
  const childPaths = mod.children.map(c => c.filename.split(path.sep).join('/'));
  assert.deepEqual(childPaths.filter(p => p.includes('/electron/')), []);
  assert.ok(childPaths.every(p => p.endsWith('/src/shared/platforms.js')));
});

test('§12 the CLI imports no store either', () => {
  const source = fs.readFileSync(CLI_PATH, 'utf8');
  // fs + path are the CLI's whole point: it is the one file in the unit allowed
  // to touch disk, and it writes exactly the `--out` path (§13).
  assert.deepEqual(requireSpecifiers(source), ['../src/shared/identity-census', 'fs', 'path']);
  assert.ok(!/\brequire\(\s*['"]electron/.test(source), 'the CLI must not require electron or any electron/** module');
});

// ---------------------------------------------------------------------------
// §13 the CLI refuses live user-data paths
// ---------------------------------------------------------------------------

test('§13 the CLI refuses to read or write inside a live data directory', () => {
  const cli = require('../scripts/identity-census.cjs');
  for (const live of [
    '/Users/someone/Library/Application Support/Fanmetrics/accounts.json',
    'C:/Users/someone/AppData/Roaming/Fanmetrics/accounts.json',
  ]) {
    assert.throws(() => cli.refuseLivePath('read', live), /live application data directory/);
  }
  assert.doesNotThrow(() => cli.refuseLivePath('read', path.join(FIXTURE_DIR, 'accounts-dataset.json')));
});

test('§13 the CLI writes exactly one file and nothing else', () => {
  const cli = require('../scripts/identity-census.cjs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'identity-census-'));
  const out = path.join(dir, 'nested', 'report.json');
  const code = cli.main([
    '--dataset', path.join(FIXTURE_DIR, 'accounts-dataset.json'),
    '--org-id', ORG,
    '--install-map', path.join(FIXTURE_DIR, 'device-install-map.json'),
    '--tombstones', path.join(FIXTURE_DIR, 'tombstones.json'),
    '--out', out,
    '--quiet',
  ]);
  assert.equal(code, 0);
  const written = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full); else written.push(full);
    }
  };
  walk(dir);
  assert.deepEqual(written, [out], 'the report path is the only file the CLI creates');
  const parsed = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(parsed.report_kind, 'identity-census-convergence-dry-run');
  assert.equal(parsed.summary.counts.mappings, 10);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('§13 the CLI exits non-zero when device tagging fails', () => {
  const cli = require('../scripts/identity-census.cjs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'identity-census-'));
  const out = path.join(dir, 'report.json');
  const code = cli.main([
    '--dataset', path.join(FIXTURE_DIR, 'accounts-dataset.json'),
    '--org-id', ORG,
    '--out', out,
    '--quiet',
  ]);
  assert.equal(code, 1, 'no install_id → fail-closed exit');
  assert.equal(fs.existsSync(out), false, 'a refused report is not written');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// §14 owner affirmations bind to ONE account, ONE slot and ONE captured id
//
// TERRA R1 (MAJOR). Round 1 kept affirmations as a flat list of obligation ids
// and asked only whether an obligation had been named ANYWHERE, so a single
// recorded OG-8a answer discharged OG-8a on every twitch row in the census.
// The owner is asked one question about one account's one slot holding one
// captured id; the recorded answer may not be spent anywhere else.
// ---------------------------------------------------------------------------

const {
  PROOF_OBLIGATION,
  LIFT_VERDICT,
  captureEvidenceKey,
  normalizeOwnerAffirmations,
} = census;

const AFFIRM_ORG = 'org-affirmation-scope';

// Two twitch accounts, each with its OWN captured id — the reviewer's repro.
const TWITCH_DATASET = Object.freeze({
  revision: 1,
  accounts: [
    { id: 'acct-a', name: 'Artist A', platforms: { twitch: { enabled: true, externalId: '111111' } } },
    { id: 'acct-b', name: 'Artist B', platforms: { twitch: { enabled: true, externalId: '222222' } } },
  ],
});

// Everything except the owner gate is satisfied, so the ONLY thing standing
// between each row and `lift_recommended` is OG-8a. That isolation is the
// point: any leakage of one owner answer onto the other row shows up as a
// second `lift_recommended`.
const fullEvidence = capturedId => ({
  captured_id: capturedId,
  capture_count: 2,
  independent_run_count: 2,
  distinct_captured_ids: [capturedId],
  provenance_markers: ['helix_users_lookup'],
  first_observed_at: '2026-07-01T00:00:00.000Z',
  identity_write_path: 'accounts_json',
});

const TWITCH_EVIDENCE = Object.freeze({
  [captureEvidenceKey('acct-a', 'twitch')]: fullEvidence('111111'),
  [captureEvidenceKey('acct-b', 'twitch')]: fullEvidence('222222'),
});

const twitchVerdicts = ownerAffirmations => {
  const c = censusAccounts(TWITCH_DATASET, {
    orgId: AFFIRM_ORG,
    captureEvidence: TWITCH_EVIDENCE,
    ownerAffirmations,
  });
  return new Map(c.lift_verdicts.map(v => [v.local_account_id, v]));
};

const scoped = over => ({
  obligation: PROOF_OBLIGATION.OG_8A,
  local_account_id: 'acct-a',
  platform_key: 'twitch',
  captured_id: '111111',
  ...over,
});

test('§14 with NO affirmation both twitch slots are owner-gated on OG-8a', () => {
  const v = twitchVerdicts(undefined);
  for (const id of ['acct-a', 'acct-b']) {
    assert.equal(v.get(id).verdict, LIFT_VERDICT.OWNER_GATE);
    assert.deepEqual(v.get(id).failing_obligations, [PROOF_OBLIGATION.OG_8A]);
  }
});

test('§14 one recorded OG-8a answer lifts ONLY the slot it names', () => {
  // The reviewer's exact repro. Pre-fix this asserted `lift_recommended` on
  // BOTH rows off one affirmation.
  const v = twitchVerdicts([scoped()]);
  assert.equal(v.get('acct-a').verdict, LIFT_VERDICT.LIFT_RECOMMENDED,
    'the affirmed slot lifts');
  assert.equal(v.get('acct-b').verdict, LIFT_VERDICT.OWNER_GATE,
    'the slot the owner was never asked about MUST NOT inherit the answer');
  assert.deepEqual(v.get('acct-b').failing_obligations, [PROOF_OBLIGATION.OG_8A]);

  const og8a = v.get('acct-b').obligations.find(o => o.obligation === PROOF_OBLIGATION.OG_8A);
  assert.match(og8a.observed, /name this obligation and none bind here/,
    'the near miss is STATED on the gated row, not silent');
  assert.match(og8a.observed, /local_account_id "acct-a" != "acct-b"/);
});

test('§14 an affirmation naming the WRONG captured id does not lift the slot it names', () => {
  // Same account, same slot, an id that is not the one the slot captured: the
  // owner answered a question about a different identity.
  const v = twitchVerdicts([scoped({ captured_id: '999999' })]);
  assert.equal(v.get('acct-a').verdict, LIFT_VERDICT.OWNER_GATE);
  assert.deepEqual(v.get('acct-a').failing_obligations, [PROOF_OBLIGATION.OG_8A]);
  assert.equal(v.get('acct-b').verdict, LIFT_VERDICT.OWNER_GATE);

  const og8a = v.get('acct-a').obligations.find(o => o.obligation === PROOF_OBLIGATION.OG_8A);
  assert.match(og8a.observed, /captured_id "999999" != the recorded "111111"/);
});

test('§14 a captured id that differs only in whitespace does not bind', () => {
  // Byte-for-byte. A padded id is not the id.
  const v = twitchVerdicts([scoped({ captured_id: ' 111111' })]);
  assert.equal(v.get('acct-a').verdict, LIFT_VERDICT.OWNER_GATE);
});

// ---------------------------------------------------------------------------
// §14b. TERRA R2 — the binding comparison is byte-for-byte on BOTH sides.
//
// Round 1 compared the affirmation against `captured_id`, which is a NORMALIZED
// view of the recorded evidence: `presentId` trims it. So an owner answer
// recorded for "104958212" discharged OG-8a against a slot whose RECORDED
// captured id was "104958212 ", and the row printed `lift_recommended` — the
// owner's authority spent on bytes they were never shown.
// ---------------------------------------------------------------------------

const PADDED_ID = '104958212';

const paddedCensus = (recorded, affirmedId) => censusAccounts(
  { revision: 1, accounts: [{ id: 'a', name: 'A', platforms: { twitch: { externalId: PADDED_ID } } }] },
  {
    orgId: AFFIRM_ORG,
    captureEvidence: {
      [captureEvidenceKey('a', 'twitch')]: {
        captured_id: recorded,
        capture_count: 2,
        independent_run_count: 2,
        distinct_captured_ids: [PADDED_ID],
        provenance_markers: ['helix_users_lookup'],
        first_observed_at: '2026-08-01T00:00:00.000Z',
        identity_write_path: 'accounts_json',
      },
    },
    ownerAffirmations: affirmedId === undefined ? undefined : [{
      obligation: PROOF_OBLIGATION.OG_8A,
      local_account_id: 'a',
      platform_key: 'twitch',
      captured_id: affirmedId,
    }],
  }
).lift_verdicts[0];

const observedFor = (verdict, obligation) =>
  verdict.obligations.find(o => o.obligation === obligation).observed;

test('§14b an affirmation for the clean id does NOT bind to a RECORDED id carrying whitespace', () => {
  // The reviewer's exact round-2 repro, verbatim in its coordinates. Pre-fix
  // this printed `lift_recommended`.
  const v = paddedCensus(`${PADDED_ID} `, PADDED_ID);
  assert.equal(v.verdict, LIFT_VERDICT.OWNER_GATE,
    'a whitespace-padded recorded id must NOT be laundered into a lift');
  assert.deepEqual(v.failing_obligations, [PROOF_OBLIGATION.OG_8A]);
  assert.match(observedFor(v, PROOF_OBLIGATION.OG_8A),
    /captured_id "104958212" != the recorded "104958212 "/);
  assert.match(observedFor(v, PROOF_OBLIGATION.OG_8A),
    /no normalization on either side/);
});

test('§14b the whitespace in the RECORDED evidence is NAMED, not laundered', () => {
  // Refusing to lift is necessary but not sufficient: refusing silently would
  // leave a capture-pipeline defect looking like an ordinary missing signature.
  const v = paddedCensus(`${PADDED_ID} `, PADDED_ID);
  for (const obligation of [PROOF_OBLIGATION.OG_8A, PROOF_OBLIGATION.PAYLOAD_AGREEMENT]) {
    const observed = observedFor(v, obligation);
    assert.match(observed, /ADVISORY/, `${obligation} must carry the advisory`);
    assert.match(observed, /is not a pure token/);
    assert.match(observed, /leading\/trailing whitespace/);
    assert.match(observed, /capture-pipeline defect/);
  }
});

test('§14b an id that fails the platform pattern is named too, whitespace or not', () => {
  const v = paddedCensus('not-a-twitch-id', undefined);
  const observed = observedFor(v, PROOF_OBLIGATION.PAYLOAD_AGREEMENT);
  assert.match(observed, /ADVISORY/);
  assert.match(observed, /does not match \^\[0-9\]\{1,20\}\$/);
  assert.doesNotMatch(observed, /leading\/trailing whitespace/,
    'only the faults that are actually present are stated');
});

test('§14b a clean recorded id carries NO advisory — the fence reports faults, not noise', () => {
  const v = paddedCensus(PADDED_ID, PADDED_ID);
  assert.equal(v.verdict, LIFT_VERDICT.LIFT_RECOMMENDED);
  for (const o of v.obligations) {
    assert.doesNotMatch(o.observed, /ADVISORY/, `${o.obligation} must stay quiet on clean evidence`);
  }
});

test('§14b an affirmation matching the recorded BYTES binds — the rule is equality, not rejection', () => {
  // The corollary that keeps the fix honest: it is not "whitespace always
  // fails", it is "the bytes must be equal". An owner shown the padded value
  // and affirming exactly it does bind — and the advisory still names the
  // defect on the lifted row, so the lift is not silent about what it rests on.
  const v = paddedCensus(`${PADDED_ID} `, `${PADDED_ID} `);
  assert.equal(v.verdict, LIFT_VERDICT.LIFT_RECOMMENDED);
  assert.match(observedFor(v, PROOF_OBLIGATION.OG_8A), /ADVISORY/);
});

test('§14b the recorded bytes are carried on the evidence, beside the normalized view', () => {
  const v = paddedCensus(`${PADDED_ID} `, undefined);
  assert.equal(v.capture_evidence.captured_id, PADDED_ID, 'the normalized view still trims');
  assert.equal(v.capture_evidence.captured_id_recorded, `${PADDED_ID} `, 'the recorded bytes are untouched');
  // `''` and whitespace-only are still ONE fact with null (D-U3C-4): nothing
  // was captured, so there are no recorded bytes to carry.
  const empty = paddedCensus('   ', undefined);
  assert.equal(empty.capture_evidence.captured_id, null);
  assert.equal(empty.capture_evidence.captured_id_recorded, null);
});

test('§14 an affirmation naming a different platform slot does not bind', () => {
  const v = twitchVerdicts([scoped({ platform_key: 'twitch_2' })]);
  assert.equal(v.get('acct-a').verdict, LIFT_VERDICT.OWNER_GATE);
  assert.equal(v.get('acct-b').verdict, LIFT_VERDICT.OWNER_GATE);
});

test('§14 two owner answers lift two slots — scoping restricts, it does not block', () => {
  const v = twitchVerdicts([
    scoped(),
    scoped({ local_account_id: 'acct-b', captured_id: '222222' }),
  ]);
  assert.equal(v.get('acct-a').verdict, LIFT_VERDICT.LIFT_RECOMMENDED);
  assert.equal(v.get('acct-b').verdict, LIFT_VERDICT.LIFT_RECOMMENDED);
  const og8a = v.get('acct-b').obligations.find(o => o.obligation === PROOF_OBLIGATION.OG_8A);
  assert.match(og8a.observed, /scoped to acct-b \/ twitch at captured id "222222"/);
});

test('§14 an unscoped or partial affirmation is a TYPED refusal, never a silent no-op', () => {
  const refused = input => assert.throws(
    () => twitchVerdicts(input),
    e => e instanceof IdentityCensusError && e.code === ERR.OWNER_AFFIRMATION_UNSCOPED,
    `expected E_OWNER_AFFIRMATION_UNSCOPED for ${JSON.stringify(input)}`
  );

  // The round-1 wire shape: a bare obligation id, i.e. "true everywhere".
  refused([PROOF_OBLIGATION.OG_8A]);
  // Partial scoping — each missing coordinate is its own refusal.
  refused([{ obligation: PROOF_OBLIGATION.OG_8A }]);
  refused([{ obligation: PROOF_OBLIGATION.OG_8A, local_account_id: 'acct-a' }]);
  refused([{ obligation: PROOF_OBLIGATION.OG_8A, local_account_id: 'acct-a', platform_key: 'twitch' }]);
  refused([scoped({ captured_id: '' })]);
  refused([scoped({ local_account_id: '   ' })]);
  refused([scoped({ captured_id: 111111 })]);
  // Not an affirmation at all.
  refused([null]);
  refused([['acct-a', 'twitch']]);
  refused('OG-8a_owner_confirms_twitch_channel_continuity');
  refused({ affirmed: [PROOF_OBLIGATION.OG_8A] });
  // An obligation this census does not evaluate is a typo, not a no-op.
  refused([scoped({ obligation: 'OG-8a' })]);

  // The refusal carries the shape the operator has to supply.
  try {
    twitchVerdicts([PROOF_OBLIGATION.OG_8A]);
    assert.fail('expected a refusal');
  } catch (e) {
    assert.equal(e.code, ERR.OWNER_AFFIRMATION_UNSCOPED);
    assert.deepEqual(Object.keys(e.detail.required_shape).sort(),
      ['captured_id', 'local_account_id', 'obligation', 'platform_key']);
    assert.equal(e.detail.index, 0);
  }

  // Absent is not malformed.
  assert.deepEqual(normalizeOwnerAffirmations(undefined), []);
  assert.deepEqual(normalizeOwnerAffirmations(null), []);
  assert.deepEqual(normalizeOwnerAffirmations([]), []);
});

test('§14 scoping cannot discharge OG-4 or FB-APP-SCOPED-ID', () => {
  // A perfectly scoped affirmation for each facebook gate. OG-5 (affirmable)
  // is discharged; the two non-dischargeable gates are RECORDED and still
  // unmet, so the row stays owner-gated. Precision of address is not evidence.
  const dataset = {
    revision: 1,
    accounts: [{ id: 'acct-fb', name: 'Artist FB', platforms: { facebook: { enabled: true, pageId: '1234567890' } } }],
  };
  const evidence = { ...fullEvidence('1234567890'), provenance_markers: ['fb_app_link'] };
  const fbScoped = obligation => ({
    obligation,
    local_account_id: 'acct-fb',
    platform_key: 'facebook',
    captured_id: '1234567890',
  });
  const c = censusAccounts(dataset, {
    orgId: AFFIRM_ORG,
    captureEvidence: { [captureEvidenceKey('acct-fb', 'facebook')]: evidence },
    ownerAffirmations: [
      fbScoped(PROOF_OBLIGATION.OG_4),
      fbScoped(PROOF_OBLIGATION.OG_5),
      fbScoped(PROOF_OBLIGATION.FB_APP_SCOPED),
    ],
  });
  const [verdict] = c.lift_verdicts;
  assert.equal(verdict.verdict, LIFT_VERDICT.OWNER_GATE);
  assert.deepEqual(verdict.failing_obligations.slice().sort(),
    [PROOF_OBLIGATION.FB_APP_SCOPED, PROOF_OBLIGATION.OG_4].sort(),
    'the two non-dischargeable gates, and ONLY those, still fail');
  const byId = new Map(verdict.obligations.map(o => [o.obligation, o]));
  assert.equal(byId.get(PROOF_OBLIGATION.OG_5).satisfied, true, 'OG-5 is affirmable and bound');
  for (const gate of [PROOF_OBLIGATION.OG_4, PROOF_OBLIGATION.FB_APP_SCOPED]) {
    assert.equal(byId.get(gate).satisfied, false);
    assert.match(byId.get(gate).observed, /RECORDED, but this gate is not dischargeable/,
      'the owner answer is recorded, not discarded — and it still does not lift');
  }
});

test('§14 the CLI refuses a legacy global affirmations file', () => {
  const cli = require('../scripts/identity-census.cjs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'identity-census-'));
  const out = path.join(dir, 'report.json');
  const affirmPath = path.join(dir, 'affirmations.json');
  const runCli = () => cli.main([
    '--dataset', path.join(FIXTURE_DIR, 'accounts-dataset.json'),
    '--org-id', ORG,
    '--install-map', path.join(FIXTURE_DIR, 'device-install-map.json'),
    '--owner-affirmations', affirmPath,
    '--out', out,
    '--quiet',
  ]);

  // The round-1 file shape reaches the census UNCHANGED and is refused there —
  // it is neither honored as a blanket lift nor quietly dropped.
  fs.writeFileSync(affirmPath, JSON.stringify({ affirmed: [PROOF_OBLIGATION.OG_8A] }), 'utf8');
  assert.equal(runCli(), 1, 'a global affirmations file is fail-closed');
  assert.equal(fs.existsSync(out), false, 'a refused report is not written');

  // Neither key at all is a usage error, not an empty affirmation list.
  fs.writeFileSync(affirmPath, JSON.stringify({ notes: 'owner said yes' }), 'utf8');
  assert.equal(runCli(), 1);
  assert.equal(fs.existsSync(out), false);

  // The scoped shape is accepted (the fixture has no twitch rows, so it simply
  // binds nowhere — an affirmation that binds nowhere is not an error).
  fs.writeFileSync(affirmPath, JSON.stringify({ affirmations: [scoped()] }), 'utf8');
  assert.equal(runCli(), 0);
  assert.equal(fs.existsSync(out), true);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('§14 the CLI help text documents the scoped shape', () => {
  const { USAGE } = require('../scripts/identity-census.cjs');
  assert.match(USAGE, /affirmations: \[ \{ obligation, local_account_id,/);
  assert.match(USAGE, /captured id/);
  assert.match(USAGE, /REFUSED/);
  assert.doesNotMatch(USAGE, /\{ affirmed: \[ "<obligation id>"/,
    'the global shape is no longer advertised');
});
