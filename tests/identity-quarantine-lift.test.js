'use strict';

// ---------------------------------------------------------------------------
// U3c — QUARANTINE LIFT: the rules, the OG-3 deletion, and the census verdict.
//
// The unit's mandate in one line: make `deriveIdentity` resolve GOING FORWARD
// for the four quarantined platforms, under proof, with every unprovable row
// left `local_only` and NAMED.
//
// Two facts govern every assertion in this file.
//
//   (a) THERE IS NO LEGACY BACKLOG. `observations`, `sync_outbox`,
//       `sync_pull_quarantine` and `subject_tombstones` are all 0 on the live
//       device, so "lifting the quarantine" is not a re-flip over existing rows
//       — there are none. It means making `deriveIdentity` return
//       `resolved: true` for a slot so the FUTURE observation emitter stamps
//       `acct:…`/`eligible` instead of `local:<uuid>`/`local_only`.
//
//   (b) BOTH HALVES MUST SHIP TOGETHER. A rule without a capture changes
//       nothing (rows merely move from `no_rule_for_platform` to
//       `no_rule_authorized_field`), and a capture without a rule changes
//       nothing (`deriveIdentity` returns at the `!rule` branch before any
//       field is examined). Neither half is observable alone, which is why the
//       fixtures below carry both.
//
// The governing asymmetry, restated because every refusal here is chosen for
// it: an UNDER-merge (unresolved, owner asked) is always acceptable. An
// OVER-merge — two real identities collapsed onto one subject_ref — never is,
// and `subject_ref` is also the tombstone and dedup join key, so it has no
// repair path once cloud rows exist.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');

const census = require('../src/shared/identity-census');
const {
  EXTERNAL_KEY_RULES,
  OPAQUE_ID_FORMATS,
  PLATFORMS_WITHOUT_RULE,
  UNRESOLVED_REASONS,
  LIFT_VERDICT,
  PROOF_OBLIGATION,
  NON_DISCHARGEABLE_OBLIGATIONS,
  deriveIdentity,
  deriveExternalKeyFromValue,
  buildReport,
  censusAccounts,
  captureEvidenceKey,
} = census;

const ORG = 'org-u3c';
const INSTALL = 'install-u3c-0001';

// The two real UC ids, used verbatim so the fixtures are shaped like the live
// device rather than like a convenient invention.
const YTM_MAX = 'UC0UonqKOEZ_ctegvDces44J';
const YTM_DELIA = 'UCHpfYuMafDRlvVJyynY-YMW';
const TWITCH_ID = '104958212';
const FB_ID = '100064123456789';

const derive = (platformKey, config) => deriveIdentity('acct-x', 'X', platformKey, config);

// ---------------------------------------------------------------------------
// §1. THE THREE NEW RULES — one block per platform, refusals enumerated.
// ---------------------------------------------------------------------------

test('§1 the three new rules exist, are PROVISIONAL_LOCAL, and never claim the contract', () => {
  for (const platform of ['facebook', 'twitch', 'youtubemusic']) {
    const rule = EXTERNAL_KEY_RULES[platform];
    assert.ok(rule, `${platform} must have a rule`);
    assert.equal(rule.provenance, 'PROVISIONAL_LOCAL',
      'the contract §7.2.1 text is not in this repository, so no new row may claim it');
    const format = OPAQUE_ID_FORMATS[platform];
    assert.equal(format.format_provenance, 'PROVISIONAL_LOCAL');
    assert.equal(format.format_provisional, true);
    assert.ok(format.format_source.length > 80, 'the assumption must be written down, not implied');
    // House shape: an opaque format may only ever be NARROWER than the floor,
    // so an assumption can refuse more but never admit more.
    for (const value of ['a/b', 'a?b', 'a#b', 'a b', 'a.b', 'a:b', '']) {
      assert.equal(census.OPAQUE_ID_STRUCTURAL_FLOOR.test(value), false);
      assert.equal(rule.derive.opaque_platform_id(value), null,
        `${platform} must refuse ${JSON.stringify(value)}`);
    }
  }
  // They left PLATFORMS_WITHOUT_RULE by gaining rules, and that list is derived
  // rather than hand-maintained, so the two facts cannot drift.
  assert.deepEqual(PLATFORMS_WITHOUT_RULE, ['bluesky', 'twitter']);
});

test('§1 twitch resolves ONLY a bare numeric Helix id, and the login is never an input', () => {
  assert.equal(derive('twitch', { externalId: TWITCH_ID }).external_key, `user_id:${TWITCH_ID}`);
  assert.equal(derive('twitch', { externalId: TWITCH_ID }).subject_ref, `acct:twitch:user_id:${TWITCH_ID}`);
  // OG-1c: the prefix is deliberately NOT `user:` — that form is login-derived
  // on four other platforms and a Twitch login is recyclable to another human.
  assert.ok(!derive('twitch', { externalId: TWITCH_ID }).external_key.startsWith('user:'));
  // A login, in any field, resolves to nothing at all.
  for (const config of [
    { username: 'eliasthornemusic' },
    { url: 'https://www.twitch.tv/eliasthornemusic' },
    { profileUrl: 'https://twitch.tv/eliasthornemusic' },
  ]) {
    const row = derive('twitch', config);
    assert.equal(row.resolved, false);
    assert.equal(row.unresolved_reason, UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD);
    assert.equal(row.sync_eligibility, 'local_only');
  }
  // The enumerated refusals, each landing local_only with a TYPED reason and
  // never a repaired value.
  for (const bad of [
    'eliasthornemusic', 'https://twitch.tv/eliasthornemusic', '104958212/', '104958212?x=1',
    '104 958 212', '104958212.', 'user_id:104958212', '', '   ',
  ]) {
    const row = derive('twitch', { externalId: bad });
    assert.equal(row.resolved, false, `${JSON.stringify(bad)} must not resolve`);
    assert.equal(row.external_key, null);
    assert.ok([UNRESOLVED_REASONS.UNPARSEABLE_EXTERNAL_IDENTITY, UNRESOLVED_REASONS.NO_EXTERNAL_IDENTITY]
      .includes(row.unresolved_reason), `${JSON.stringify(bad)} needs a typed reason`);
  }
});

test('§1 youtubemusic resolves the UC id from every live spelling and refuses the rest', () => {
  const expect = `channel:${YTM_MAX}`;
  assert.equal(derive('youtubemusic', { externalId: YTM_MAX }).external_key, expect);
  for (const url of [
    `music.youtube.com/channel/${YTM_MAX}`,
    `music.youtube.com/channel/${YTM_MAX}?si=R4Zo4aPbm2iA9q4a`,
    `https://music.youtube.com/channel/${YTM_MAX}`,
    `https://www.youtube.com/channel/${YTM_MAX}`,
    `HTTPS://Music.YouTube.com/channel/${YTM_MAX}`,
    `music.youtube.com/channel/${YTM_MAX}/`,
  ]) {
    assert.equal(derive('youtubemusic', { url }).external_key, expect, `${url} must resolve`);
  }
  // OG-2 SEPARATE: the same token on the two base platforms is deliberately two
  // different refs. Folding them would assert a Topic channel and an artist's
  // main channel are one identity, which nothing proves.
  assert.equal(derive('youtubemusic', { externalId: YTM_MAX }).subject_ref,
    `acct:youtubemusic:channel:${YTM_MAX}`);
  assert.notEqual(derive('youtubemusic', { externalId: YTM_MAX }).subject_ref,
    derive('youtube', { externalId: YTM_MAX }).subject_ref);
  // Every enumerated refusal, all under-merges.
  for (const bad of [
    'eliasthornemusic',                                   // bare non-UC token
    'music.youtube.com/@eliasthornemusic',                // handle form — none exists on YTM
    `https://music.youtube.com/@eliasthornemusic`,
    `MPLA${YTM_MAX}`,                                   // OG-1b REFUSED
    YTM_MAX.toLowerCase(),                              // lowercase uc…
    `music.youtube.com/channel/${YTM_MAX}/videos`,      // sub-route
    `ftp://music.youtube.com/channel/${YTM_MAX}`,       // non-http scheme
    `music.youtube.com/browse/${YTM_MAX}`,
  ]) {
    for (const field of ['externalId', 'url']) {
      const row = derive('youtubemusic', { [field]: bad });
      assert.equal(row.resolved, false, `${field}=${JSON.stringify(bad)} must not resolve`);
      assert.equal(row.subject_ref, 'local:acct-x');
      assert.equal(row.sync_eligibility, 'local_only');
      assert.ok(row.unresolved_reason, 'the refusal must be typed');
    }
  }
  // A YTM username is NOT an authorized field kind: Topic channels have no
  // handle form, so a bare token there is an unparsed paste, not a handle.
  assert.equal(derive('youtubemusic', { username: 'eliasthornemusic' }).unresolved_reason,
    UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD);
});

test('§1 facebook resolves only an all-digits id, under the CLAIM-NEUTRAL fbid: prefix', () => {
  // D-U3C-1: `fbid:` and NOT `page:`. Every U3b-captured facebook id came from
  // `fb://profile/` app-link markers and may be app-scoped; a prefix asserting
  // Page-ness would assert what the evidence has not proven — in the very key
  // that is also the tombstone/dedup join key.
  assert.equal(derive('facebook', { pageId: FB_ID }).external_key, `fbid:${FB_ID}`);
  assert.equal(derive('facebook', { externalId: FB_ID }).subject_ref, `acct:facebook:fbid:${FB_ID}`);
  assert.ok(!derive('facebook', { pageId: FB_ID }).external_key.startsWith('page:'),
    'the `page:` prefix asserts Page-ness the evidence does not support');
  // OG-5 REFUSED AND RECORDED: no handle-derived facebook key, ever. This is
  // the assertion that closes the "instagram and tiktok accept handles, so
  // facebook may too" argument permanently.
  for (const config of [
    { username: 'eliasthornemusic' },
    { username: 'DeliaMarshMusic' },
    { username: 'elias.thorne.50999' },
    { url: 'https://www.facebook.com/eliasthornemusic' },
    { profileUrl: 'https://facebook.com/DeliaMarshMusic' },
  ]) {
    const row = derive('facebook', config);
    assert.equal(row.resolved, false, `${JSON.stringify(config)} must never resolve`);
    assert.equal(row.unresolved_reason, UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD);
  }
  // `page_id` provably carries vanity handles today (the UI labels the input
  // "Page username or ID"), so a non-numeric value is REFUSED, never coerced.
  for (const bad of ['eliasthornemusic', 'elias.thorne.50999', '1234', 'pfbid02abc', `${FB_ID}/`, `${FB_ID}?x=1`]) {
    const row = derive('facebook', { pageId: bad });
    assert.equal(row.resolved, false, `${JSON.stringify(bad)} must not resolve`);
    assert.ok(row.unresolved_reason);
  }
});

// ---------------------------------------------------------------------------
// §2. OG-3 — THE HANDLE BRANCH IS GONE.
// ---------------------------------------------------------------------------

test('§2 OG-3: a youtube row whose only identity is a handle is local_only with a typed reason', () => {
  // All three spellings the live device could plausibly hold. Before this unit
  // the second and third resolved to `user:eliasthornemusic`, `eligible` — an
  // active over-merge vector, because Google releases a changed handle back
  // into the pool for another channel to claim.
  const cases = [
    [{ username: 'eliasthornemusic' }, UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD],
    [{ username: '@eliasthornemusic' }, UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD],
    [{ url: 'https://youtube.com/@eliasthornemusic' }, UNRESOLVED_REASONS.UNPARSEABLE_EXTERNAL_IDENTITY],
    [{ url: 'https://www.youtube.com/@themrsynthmanofficial' }, UNRESOLVED_REASONS.UNPARSEABLE_EXTERNAL_IDENTITY],
    [{ externalId: '@eliasthornemusic' }, UNRESOLVED_REASONS.UNPARSEABLE_EXTERNAL_IDENTITY],
  ];
  for (const [config, reason] of cases) {
    const row = derive('youtube', config);
    assert.equal(row.resolved, false, `${JSON.stringify(config)} must not resolve`);
    assert.equal(row.external_key, null);
    assert.equal(row.subject_ref, 'local:acct-x');
    assert.equal(row.sync_eligibility, 'local_only');
    assert.equal(row.unresolved_reason, reason);
  }
});

test('§2 OG-3: THE FORBIDDEN SHORTCUT — prepending @ to a bare username resolves nothing', () => {
  // This was the cheapest visible green in the whole campaign: adding `@` to
  // the two bare live usernames flipped both rows to `eligible` with no scraper
  // change, no capture run and no owner gate — and minted a recycled-identifier
  // key. It is pinned here so it cannot be rediscovered under schedule pressure.
  for (const stored of ['eliasthornemusic', 'themrsynthmanofficial']) {
    const bare = derive('youtube', { username: stored });
    const atted = derive('youtube', { username: `@${stored}` });
    assert.equal(bare.resolved, false);
    assert.equal(atted.resolved, false, 'prepending @ must NOT produce an eligible row');
    assert.equal(atted.sync_eligibility, 'local_only');
  }
});

test('§2 OG-3: no census run anywhere produces a user: youtube key', () => {
  const dataset = {
    revision: 1,
    accounts: [{
      id: 'acct-yt',
      name: 'Elias Thorne',
      platforms: {
        youtube: { username: 'eliasthornemusic' },
        youtube_2: { username: '@themrsynthmanofficial' },
        youtube_3: { url: 'https://youtube.com/@eliasthornemusic' },
        youtube_4: { externalId: 'UCq7Lm2Xv8Bd4Rn0Ts6Yh3Wk' },
      },
    }],
  };
  const c = censusAccounts(dataset, { orgId: ORG });
  const youtubeKeys = c.identities.filter(r => r.base_platform === 'youtube' && r.resolved)
    .map(r => r.external_key);
  assert.deepEqual(youtubeKeys, ['channel:UCq7Lm2Xv8Bd4Rn0Ts6Yh3Wk']);
  assert.equal(youtubeKeys.some(k => k.startsWith('user:')), false);
  assert.equal(JSON.stringify(c).includes('acct:youtube:user:'), false,
    'not one user:<handle> youtube key may appear anywhere in the census output');
  // The channel branch is untouched: deletion only ever narrows.
  assert.equal(c.counts.resolved, 1);
  assert.equal(c.counts.unresolved, 3);
});

// ---------------------------------------------------------------------------
// §3. THE LIVE-SHAPED FIXTURE, and the verdict for each of the eight slots.
// ---------------------------------------------------------------------------

// Shaped like the eight live slots, verbatim in every identity-bearing value:
// `page_id`, `external_id` and `profile_url` are NULL on all eight, and the
// only value on file is the operator-typed `username`.
function liveShapedDataset(overrides) {
  const over = overrides || {};
  // Overrides are keyed `<accountId>::<platformKey>` so a patch to one
  // account's facebook slot cannot silently land on the other account's too —
  // which would itself manufacture the cross-account id collision the census
  // exists to catch, and hide every other finding behind it.
  const merge = (accountId, platformKey, config) => ({
    ...config, ...(over[`${accountId}::${platformKey}`] || {}),
  });
  return {
    revision: 28,
    accounts: [
      {
        id: 'acct-a',
        name: 'Elias Thorne',
        platforms: {
          facebook: merge('acct-a', 'facebook', { username: 'eliasthornemusic' }),
          facebook_2: merge('acct-a', 'facebook_2', { username: 'elias.thorne.50999' }),
          twitch: merge('acct-a', 'twitch', { username: 'eliasthornemusic' }),
          youtube: merge('acct-a', 'youtube', { username: 'eliasthornemusic' }),
          youtube_2: merge('acct-a', 'youtube_2', { username: 'themrsynthmanofficial' }),
          youtubemusic: merge('acct-a', 'youtubemusic', {
            username: `music.youtube.com/channel/${YTM_MAX}?si=R4Zo4aPbm2iA9q4a`,
          }),
        },
      },
      {
        id: 'acct-b',
        name: 'Delia Marsh',
        platforms: {
          facebook: merge('acct-b', 'facebook', { username: 'DeliaMarshMusic' }),
          youtubemusic: merge('acct-b', 'youtubemusic', {
            username: `music.youtube.com/channel/${YTM_DELIA}`,
          }),
        },
      },
    ],
  };
}

// Matches what scripts/identity-live-extract.cjs actually reports off the live
// database today: 54 and 51 youtubemusic payloads, one distinct id each, and
// ZERO captures on facebook / twitch / youtube.
const LIVE_SHAPED_EVIDENCE = {
  [captureEvidenceKey('acct-a', 'youtubemusic')]: {
    captured_id: YTM_MAX, capture_count: 54, independent_run_count: 37,
    distinct_captured_ids: [YTM_MAX], provenance_markers: [], artist_id_sources: [],
    artist_id_agrees_with_profile_url: true, first_observed_at: null, identity_write_path: null,
  },
  [captureEvidenceKey('acct-b', 'youtubemusic')]: {
    captured_id: YTM_DELIA, capture_count: 51, independent_run_count: 42,
    distinct_captured_ids: [YTM_DELIA], provenance_markers: [], artist_id_sources: [],
    artist_id_agrees_with_profile_url: true, first_observed_at: null, identity_write_path: null,
  },
};

function verdictsFor(dataset, options) {
  const c = censusAccounts(dataset, { orgId: ORG, ...(options || {}) });
  const map = {};
  for (const v of c.lift_verdicts) map[`${v.local_account_id}::${v.platform_key}`] = v;
  return map;
}

test('§3 all eight live-shaped slots are owner_gate today — nothing lifts on this evidence', () => {
  const v = verdictsFor(liveShapedDataset(), { captureEvidence: LIVE_SHAPED_EVIDENCE });
  const slots = [
    'acct-a::facebook', 'acct-a::facebook_2', 'acct-a::twitch',
    'acct-a::youtube', 'acct-a::youtube_2', 'acct-a::youtubemusic',
    'acct-b::facebook', 'acct-b::youtubemusic',
  ];
  assert.deepEqual(Object.keys(v).sort(), slots.slice().sort());
  for (const slot of slots) {
    assert.equal(v[slot].verdict, LIFT_VERDICT.OWNER_GATE, `${slot} must be owner-gated`);
    assert.ok(v[slot].failing_obligations.length > 0, `${slot} must NAME what is missing`);
    assert.match(v[slot].owner_gate_reason, /^lift refused: /);
    // Landing a rule without a capture changes nothing except the reason: every
    // one of these rows is still local_only.
    assert.equal(v[slot].sync_eligibility, 'local_only');
  }
  // The facebook rows fail on the two gates no input can discharge.
  for (const slot of ['acct-a::facebook', 'acct-a::facebook_2', 'acct-b::facebook']) {
    for (const gate of NON_DISCHARGEABLE_OBLIGATIONS) {
      assert.ok(v[slot].failing_obligations.includes(gate), `${slot} must name ${gate}`);
    }
  }
  // The twitch row fails on the capture obligations AND on OG-8a.
  assert.ok(v['acct-a::twitch'].failing_obligations.includes(PROOF_OBLIGATION.OG_8A));
  // The youtubemusic rows fail on OG-11 (no capture ever named the subscribe
  // button) and on the provenance marker, which the historic payloads predate.
  for (const slot of ['acct-a::youtubemusic', 'acct-b::youtubemusic']) {
    assert.ok(v[slot].failing_obligations.includes(PROOF_OBLIGATION.OG_11));
    assert.ok(v[slot].failing_obligations.includes(PROOF_OBLIGATION.PROVENANCE_MARKER));
  }
});

test('§3 a youtubemusic slot with every obligation discharged is the ONE row that lifts', () => {
  const dataset = liveShapedDataset({
    'acct-a::youtubemusic': {
      username: `music.youtube.com/channel/${YTM_MAX}`,
      externalId: YTM_MAX,
      externalIdSource: 'subscribe_button',
      externalIdFirstObservedAt: '2026-08-05T10:00:00.000Z',
    },
  });
  const evidence = {
    ...LIVE_SHAPED_EVIDENCE,
    [captureEvidenceKey('acct-a', 'youtubemusic')]: {
      captured_id: YTM_MAX, capture_count: 55, independent_run_count: 38,
      distinct_captured_ids: [YTM_MAX], provenance_markers: ['subscribe_button'],
      artist_id_sources: ['subscribe_button'], artist_id_agrees_with_profile_url: true,
      first_observed_at: '2026-08-05T10:00:00.000Z', identity_write_path: 'accounts_json',
    },
  };
  const v = verdictsFor(dataset, { captureEvidence: evidence });
  assert.equal(v['acct-a::youtubemusic'].verdict, LIFT_VERDICT.LIFT_RECOMMENDED);
  assert.deepEqual(v['acct-a::youtubemusic'].failing_obligations, []);
  assert.equal(v['acct-a::youtubemusic'].sync_eligibility, 'eligible');
  assert.equal(v['acct-a::youtubemusic'].subject_ref, `acct:youtubemusic:channel:${YTM_MAX}`);
  // Every other slot is untouched by one row earning a lift.
  assert.equal(v['acct-b::youtubemusic'].verdict, LIFT_VERDICT.OWNER_GATE);
  assert.equal(v['acct-a::twitch'].verdict, LIFT_VERDICT.OWNER_GATE);
});

test('§3 twitch: the machinery lands and the flip WAITS on OG-8a', () => {
  const backfilled = {
    username: 'eliasthornemusic', externalId: TWITCH_ID,
    externalIdSource: 'helix_get_users', externalIdFirstObservedAt: '2026-08-05T10:00:00.000Z',
  };
  const evidence = {
    [captureEvidenceKey('acct-a', 'twitch')]: {
      captured_id: TWITCH_ID, capture_count: 2, independent_run_count: 2,
      distinct_captured_ids: [TWITCH_ID], provenance_markers: ['helix_get_users'],
      artist_id_sources: [], artist_id_agrees_with_profile_url: null,
      first_observed_at: '2026-08-05T10:00:00.000Z', identity_write_path: 'accounts_json',
    },
  };
  // Everything a builder can prove is proven — and the row still does not lift.
  const gated = verdictsFor(liveShapedDataset({ 'acct-a::twitch': backfilled }), { captureEvidence: evidence });
  assert.equal(gated['acct-a::twitch'].verdict, LIFT_VERDICT.OWNER_GATE);
  assert.deepEqual(gated['acct-a::twitch'].failing_obligations, [PROOF_OBLIGATION.OG_8A]);
  // One recorded owner answer — the resolved id shown beside display_name and
  // avatar, one question, one account — and only then does it lift. TERRA R1:
  // the answer carries all four coordinates of the question it answered, so it
  // discharges OG-8a on THIS account's THIS slot at THIS captured id and
  // nowhere else. See tests/identity-census.test.js §14 for the scoping proof.
  const affirmed = verdictsFor(liveShapedDataset({ 'acct-a::twitch': backfilled }), {
    captureEvidence: evidence,
    ownerAffirmations: [{
      obligation: PROOF_OBLIGATION.OG_8A,
      local_account_id: 'acct-a',
      platform_key: 'twitch',
      captured_id: TWITCH_ID,
    }],
  });
  assert.equal(affirmed['acct-a::twitch'].verdict, LIFT_VERDICT.LIFT_RECOMMENDED);
});

test('§3 FACEBOOK CANNOT LIFT — not with a captured id, not with an owner affirmation', () => {
  // The full machinery, exercised end to end: a numeric id, a named capture
  // path, two independent runs, a first-observed timestamp, the sanctioned
  // write path, and an owner affirmation for every affirmable gate. The row
  // still does not lift, because OG-4 (Page vs personal profile — the U3b probe
  // returned `fb://profile/` uniformly and did NOT distinguish) and the
  // app-scoped-id hazard are open owner items no input can discharge.
  const dataset = liveShapedDataset({
    'acct-a::facebook': {
      username: 'eliasthornemusic', pageId: FB_ID,
      externalIdSource: 'og_html', externalIdFirstObservedAt: '2026-08-05T10:00:00.000Z',
      externalId: FB_ID,
    },
  });
  const evidence = {
    [captureEvidenceKey('acct-a', 'facebook')]: {
      captured_id: FB_ID, capture_count: 4, independent_run_count: 3,
      distinct_captured_ids: [FB_ID], provenance_markers: ['og_html'],
      artist_id_sources: [], artist_id_agrees_with_profile_url: null,
      first_observed_at: '2026-08-05T10:00:00.000Z', identity_write_path: 'accounts_json',
    },
  };
  // TERRA R1: every affirmation here is PRECISELY scoped to this account, this
  // slot and the id this slot actually captured — the strongest input the owner
  // can give. Scoping decides which row an answer reaches; it never converts a
  // non-dischargeable gate into a dischargeable one.
  const fbAffirmation = obligation => ({
    obligation,
    local_account_id: 'acct-a',
    platform_key: 'facebook',
    captured_id: FB_ID,
  });
  const v = verdictsFor(dataset, {
    captureEvidence: evidence,
    ownerAffirmations: [
      ...NON_DISCHARGEABLE_OBLIGATIONS.map(fbAffirmation),
      fbAffirmation(PROOF_OBLIGATION.OG_5),
      fbAffirmation(PROOF_OBLIGATION.OG_8A),
    ],
  });
  const row = v['acct-a::facebook'];
  assert.equal(row.verdict, LIFT_VERDICT.OWNER_GATE, 'a facebook row that lifts is a unit failure');
  assert.deepEqual(row.failing_obligations.slice().sort(), NON_DISCHARGEABLE_OBLIGATIONS.slice().sort());
  // The affirmation is RECORDED and visibly rejected, not silently ignored.
  for (const gate of NON_DISCHARGEABLE_OBLIGATIONS) {
    const entry = row.obligations.find(o => o.obligation === gate);
    assert.equal(entry.satisfied, false);
    assert.match(entry.observed, /not dischargeable by input/);
  }
});

// ---------------------------------------------------------------------------
// §4. MUTANT GUARDS. Each of these is the test that must FAIL when the
// corresponding defect is introduced — the reason the suite defends the one
// error that is never acceptable, rather than merely describing it.
// ---------------------------------------------------------------------------

test('§4 MUTANT-1 GUARD: a mutable handle can never mint one subject_ref for two accounts', () => {
  // The DB-AUDIT / Daydreamer shape, exactly: two GENUINELY DIFFERENT accounts
  // that share nothing but a handle-shaped value. A dedup keyed on that handle
  // hands them one identity. Every quarantine-lift platform must refuse.
  const shared = {
    facebook: { username: 'eliasthornemusic' },
    twitch: { username: 'eliasthornemusic' },
    youtube: { username: 'eliasthornemusic' },
    youtubemusic: { username: 'eliasthornemusic' },
  };
  const dataset = {
    revision: 1,
    accounts: [
      { id: 'acct-one', name: 'Elias Thorne', platforms: { ...shared } },
      { id: 'acct-two', name: 'Elias Thorne', platforms: { ...shared } },
    ],
  };
  const c = censusAccounts(dataset, { orgId: ORG });
  assert.equal(c.counts.resolved, 0, 'a shared handle must resolve to nothing on all four platforms');
  assert.deepEqual(c.duplicate_clusters, [], 'no cluster may be minted from a mutable handle');
  // Each row keeps its OWN local: fallback, so the two accounts stay two.
  const refs = new Set(c.identities.map(r => r.subject_ref));
  assert.deepEqual([...refs].sort(), ['local:acct-one', 'local:acct-two']);
  // And the same handle on two accounts is not one subject_ref anywhere.
  for (const platform of ['facebook', 'twitch', 'youtube', 'youtubemusic']) {
    const one = deriveIdentity('acct-one', 'Elias Thorne', platform, shared[platform]);
    const two = deriveIdentity('acct-two', 'Elias Thorne', platform, shared[platform]);
    assert.notEqual(one.subject_ref, two.subject_ref, `${platform} must not pair two accounts on a handle`);
  }
});

test('§4 MUTANT-2 GUARD: the census rules ARE the only derivation — no second parser', () => {
  // `electron/v2/sync/subject-resolver.js` builds its inverse index by RE-RUNNING
  // `deriveIdentity` (subject-resolver.js:180) rather than by re-parsing an
  // `acct:` ref, because a second copy of the rules would be a second opinion
  // about identity. That means a recipe change changes the pull-side answer on
  // every device simultaneously, and the forward and inverse CANNOT be
  // versioned independently. This test pins the coupling itself.
  const resolverSource = require('fs')
    .readFileSync(require.resolve('../electron/v2/sync/subject-resolver.js'), 'utf8');
  assert.match(resolverSource, /require\(['"]\.\.\/\.\.\/\.\.\/src\/shared\/identity-census['"]\)/,
    'the resolver must import the census module rather than carry its own rules');
  assert.match(resolverSource, /deriveIdentity\(/,
    'the inverse index must be built by re-running deriveIdentity');
  // No new-rule prefix may appear as a string literal anywhere in the resolver:
  // that would be the first byte of a second parser.
  for (const prefix of ['user_id:', 'fbid:', 'channel:', 'artist:']) {
    assert.equal(resolverSource.includes(`'${prefix}`), false,
      `the resolver must not carry the literal ${prefix} — that is a second opinion about identity`);
  }
});

test('§4 MUTANT-3 GUARD: a lift without proof obligations is REFUSED, one obligation at a time', () => {
  // The full-proof baseline: every obligation satisfied, so the row lifts. Each
  // case below removes exactly ONE piece of evidence and asserts the verdict
  // flips to owner_gate NAMING that obligation — never `lift_recommended`.
  const full = {
    captured_id: YTM_MAX, capture_count: 55, independent_run_count: 38,
    distinct_captured_ids: [YTM_MAX], provenance_markers: ['subscribe_button'],
    artist_id_sources: ['subscribe_button'], artist_id_agrees_with_profile_url: true,
    first_observed_at: '2026-08-05T10:00:00.000Z', identity_write_path: 'accounts_json',
  };
  const slotConfig = {
    username: `music.youtube.com/channel/${YTM_MAX}`,
    externalId: YTM_MAX,
    externalIdFirstObservedAt: '2026-08-05T10:00:00.000Z',
  };
  const run = evidence => verdictsFor(
    liveShapedDataset({ 'acct-a::youtubemusic': slotConfig }),
    { captureEvidence: { [captureEvidenceKey('acct-a', 'youtubemusic')]: evidence } },
  )['acct-a::youtubemusic'];

  assert.equal(run(full).verdict, LIFT_VERDICT.LIFT_RECOMMENDED, 'the baseline must lift');

  const removals = [
    [{ provenance_markers: [] }, PROOF_OBLIGATION.PROVENANCE_MARKER],
    [{ artist_id_sources: ['resolved_input_fallback'] }, PROOF_OBLIGATION.OG_11],
    [{ artist_id_agrees_with_profile_url: false }, PROOF_OBLIGATION.YTM_URL_EQUALITY],
    [{ first_observed_at: null }, PROOF_OBLIGATION.FIRST_OBSERVED_AT],
    [{ identity_write_path: 'sqlite_direct' }, PROOF_OBLIGATION.WRITTEN_THROUGH_WRITE_MODEL],
    [{ distinct_captured_ids: [YTM_MAX, YTM_DELIA] }, PROOF_OBLIGATION.PAYLOAD_AGREEMENT],
    [{ captured_id: YTM_DELIA, distinct_captured_ids: [YTM_DELIA] }, PROOF_OBLIGATION.STORED_MATCHES_PAYLOAD],
  ];
  for (const [patch, expected] of removals) {
    const row = run({ ...full, ...patch });
    assert.equal(row.verdict, LIFT_VERDICT.OWNER_GATE,
      `removing ${expected} must refuse the lift, not weaken it`);
    assert.ok(row.failing_obligations.includes(expected),
      `the verdict must NAME ${expected}; it said [${row.failing_obligations.join(', ')}]`);
    assert.match(row.owner_gate_reason, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  // And with no evidence supplied at all, the row is gated on everything
  // measurable rather than lifting by default.
  const bare = verdictsFor(liveShapedDataset({ 'acct-a::youtubemusic': slotConfig }), {})['acct-a::youtubemusic'];
  assert.equal(bare.verdict, LIFT_VERDICT.OWNER_GATE);
  assert.ok(bare.failing_obligations.length >= 4);
});

test('§4 MUTANT-3 GUARD: a cross-platform id collision is a hard stop, never an auto-merge', () => {
  // The specific fabricated match the dossier refuses by name: copying a
  // youtubemusic Topic-channel UC id into a youtube slot would assert that a
  // Topic channel and the artist's main channel are one identity.
  const dataset = liveShapedDataset({
    'acct-a::youtubemusic': { externalId: YTM_MAX, externalIdFirstObservedAt: '2026-08-05T10:00:00.000Z' },
    'acct-a::youtube': { externalId: YTM_MAX, externalIdFirstObservedAt: '2026-08-05T10:00:00.000Z' },
  });
  const v = verdictsFor(dataset, {});
  for (const slot of ['acct-a::youtube', 'acct-a::youtubemusic']) {
    assert.equal(v[slot].verdict, LIFT_VERDICT.OWNER_GATE);
    assert.ok(v[slot].failing_obligations.includes(PROOF_OBLIGATION.NO_ID_COLLISION));
    const entry = v[slot].obligations.find(o => o.obligation === PROOF_OBLIGATION.NO_ID_COLLISION);
    assert.match(entry.observed, /cross-platform collision is a hard stop/);
  }
});

// ---------------------------------------------------------------------------
// §5. The report keeps every determinism guarantee it had before §4.8.
// ---------------------------------------------------------------------------

test('§5 the extended report stays deterministic, dry-run, and device-tagged', () => {
  const options = {
    orgId: ORG, installId: INSTALL, captureEvidence: LIVE_SHAPED_EVIDENCE,
    generatedAt: '2026-08-05T12:00:00.000Z', datasetLabel: 'live-shaped',
  };
  const a = buildReport(liveShapedDataset(), options);
  const b = buildReport(liveShapedDataset(), options);
  assert.equal(census.renderJsonReport(a), census.renderJsonReport(b), 'two runs must be byte-identical');
  assert.equal(a.dry_run, true);
  assert.equal(a.writes_performed, 'none');
  assert.equal(a.cloud_identity_minted, false);
  for (const row of a.convergence.mappings) assert.equal(row.auto_merge, false);
  for (const row of a.convergence.proposed_platform_accounts) assert.equal(row.auto_merge, false);
  // Recursively key-sorted output.
  const json = JSON.parse(census.renderJsonReport(a));
  const checkSorted = (node) => {
    if (Array.isArray(node)) { node.forEach(checkSorted); return; }
    if (node && typeof node === 'object') {
      const keys = Object.keys(node);
      assert.deepEqual(keys, keys.slice().sort());
      keys.forEach(k => checkSorted(node[k]));
    }
  };
  checkSorted(json);
  // The device-tagging precondition still throws rather than defaulting.
  assert.throws(
    () => buildReport(liveShapedDataset({ 'acct-a::youtubemusic': { externalId: YTM_MAX } }), { orgId: ORG }),
    e => e.code === census.ERR.MAPPING_ROW_UNTAGGED,
  );
  // The verdict machinery is documented in the report a reviewer actually reads.
  assert.deepEqual(a.normalization_table.non_dischargeable_obligations, NON_DISCHARGEABLE_OBLIGATIONS);
  assert.deepEqual(a.normalization_table.quarantine_lift_platforms,
    ['facebook', 'twitch', 'youtube', 'youtubemusic']);
  assert.match(a.normalization_table.lift_verdict_note, /CENSUS VERDICT, not a builder judgment/);
  assert.match(census.renderHumanSummary(a), /QUARANTINE LIFT VERDICTS \(reported, never applied\)/);
});

test('§5 deriveExternalKeyFromValue answers only about a VALUE and never widens convergence', () => {
  // It is the never-clobber question, and its answer reaches no subject_ref.
  assert.equal(deriveExternalKeyFromValue('youtubemusic', `music.youtube.com/channel/${YTM_MAX}`).external_key,
    `channel:${YTM_MAX}`);
  assert.equal(deriveExternalKeyFromValue('youtube', '@eliasthornemusic'), null,
    'OG-3 removed the branch, so the guard sees no identity in a handle either');
  assert.equal(deriveExternalKeyFromValue('twitch', 'eliasthornemusic'), null);
  assert.equal(deriveExternalKeyFromValue('twitch', TWITCH_ID).external_key, `user_id:${TWITCH_ID}`);
  assert.equal(deriveExternalKeyFromValue('bluesky', 'anything'), null, 'no rule, no answer');
  for (const empty of ['', '   ', null, undefined, 42, {}]) {
    assert.equal(deriveExternalKeyFromValue('twitch', empty), null);
  }
  // A platform_key with a config-slot suffix folds to its base platform, the
  // same way deriveIdentity does.
  assert.equal(deriveExternalKeyFromValue('youtubemusic_2', YTM_MAX).external_key, `channel:${YTM_MAX}`);
});
