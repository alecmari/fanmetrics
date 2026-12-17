'use strict';

// ---------------------------------------------------------------------------
// Local identity census + dry-run cloud convergence proposal.
//
// Breakdown v1.3 §2.5 steps 4-7 ("Build a read-only local identity census",
// "Generate a dry-run convergence report with exact/fuzzy/unresolved matches",
// "Explicitly resolve the four known duplicate local account UUIDs", "Require
// owner approval for every ambiguous merge"), under the §N.1 IDENTITY-BEFORE-
// OUTBOX gate.
//
// WHAT THIS MODULE IS NOT
// -----------------------
//   - It is not a migration. It writes nothing, anywhere. It has no `fs`, no
//     `path`, no `electron`, no store import, and no clock. Its only import is
//     the canonical platform list (house rule: never inline the base-platform
//     regex). A caller serializes the returned report; this module only builds
//     and renders strings.
//   - It does not mint cloud identity. Every "proposed" ref it emits is a
//     DETERMINISTIC PLACEHOLDER derived from the normalized identity, never a
//     UUID. Breakdown v1.3 §2.5 step 12 (§N.1 §D / D8): `artists`,
//     `platform_accounts` and `account_links` are minted on the single
//     evidence-writer device, and "two devices minting concurrently can create
//     two cloud artists for one real artist, and there is no repair path once
//     they have". A dry run that handed out UUIDs would be that defect.
//   - It does not merge. It PROPOSES. Every ambiguous cluster is returned with
//     `requires_owner_approval: true` and decision `FOR-OWNER-APPROVAL`
//     (§2.5 step 7); nothing in this file can flip that to an auto-merge.
//
// IDENTITY DERIVATION — WHOSE RULE IS WHOSE
// -----------------------------------------
// The composition rule is quoted from the collector contract §7.2 via the
// ALIGN-1 decision dossier (docs/alpha/ALIGN-1-DECISION-DOSSIER.md):
//
//     "subject_ref = 'acct:' + base_platform + ':' + external_key"      (L186)
//     "Fail-closed fallback: if no external identity is resolvable,
//      subject_ref = 'local:' + account_id and the sink forces
//      sync_eligibility:'local_only' — a row that cannot converge is never
//      allowed to pretend it can."                                     (L500)
//     "platform_key (instagram_2) is NOT in subject_ref — it is a device-local
//      config-slot label"                                              (L187)
//     "Convergence claims hold only for platforms with a rule in this table"
//                                                                      (L562)
//
// Only THREE rows of the §7.2.1 normalization table are quoted verbatim
// anywhere in this repository — spotify in the dossier (L491-492), and
// instagram / tiktok / spotify under the "Quoted rows" header of the ALIGN-1
// probe (docs/alpha/verification/evidence-2026-08-01/align1-probe.mjs L325-331)
// — so only those three are marked `CONTRACT_7_2_1`. The contract's own
// §7.2.1 text is NOT in the repo — see
// `NORMALIZATION_TABLE_PROVENANCE`. Every other row here is
// `PROVISIONAL_LOCAL`: it is a defensible reading, it is pinned by test, and it
// is NOT a claim about the frozen table. A platform with no row at all takes
// the fail-closed `local:` fallback rather than a guess.
//
// A RULE AUTHORIZES FIELDS, NOT JUST STRINGS
// ------------------------------------------
// A local platform slot carries five identity-bearing fields and they do not
// mean the same thing. `username` is a handle a human typed; `url`/`profileUrl`
// are profile URLs; `externalId` and `pageId` are OPAQUE identifiers the
// platform assigned (TikTok stores `openid-…` there — see
// tests/connections-compound-platform.test.js:86-94 — and Instagram stores a
// numeric page id). A rule whose quoted text says "username lowercased" says
// nothing whatsoever about an opaque id, and lowercasing an opaque id can
// collapse two genuinely distinct external identities into one — the exact
// irreversible failure §N.1 §D/D8 says has no repair path.
//
// So each rule declares, per FIELD SEMANTIC, which derivation its own quoted
// text authorizes (`derive` below). A field whose semantic the rule does not
// authorize is NOT normalized, NOT case-folded and NOT guessed at: the row goes
// unresolved on `no_rule_authorized_field`. The governing asymmetry throughout
// this module: an UNDER-merge (unresolved, owner asked) is always acceptable;
// an OVER-merge (two real identities collapsed) never is.
// ---------------------------------------------------------------------------

const { getBasePlatform, PLATFORM_SET } = require('./platforms');

// ---------------------------------------------------------------------------
// §1. Error codes. Every refusal is a named, catchable code — never a silent
// omission and never a `console.warn`.
// ---------------------------------------------------------------------------

const ERR = Object.freeze({
  DATASET_SHAPE: 'E_CENSUS_DATASET_SHAPE',
  DATASET_DUPLICATE_ACCOUNT_ID: 'E_DATASET_DUPLICATE_ACCOUNT_ID',
  MAPPING_ROW_UNTAGGED: 'E_MAPPING_ROW_UNTAGGED',
  ORG_ID_REQUIRED: 'E_CENSUS_ORG_ID_REQUIRED',
  OWNER_AFFIRMATION_UNSCOPED: 'E_OWNER_AFFIRMATION_UNSCOPED',
});

class IdentityCensusError extends Error {
  constructor(code, message, detail) {
    super(`${code}: ${message}`);
    this.name = 'IdentityCensusError';
    this.code = code;
    this.detail = detail || null;
  }
}

// ---------------------------------------------------------------------------
// §2. Provenance of the normalization table.
// ---------------------------------------------------------------------------

const NORMALIZATION_TABLE_VERSION = 1;

const NORMALIZATION_TABLE_PROVENANCE = Object.freeze({
  CONTRACT_7_2_1: Object.freeze({
    id: 'CONTRACT_7_2_1',
    source: 'COLLECTOR contract §7.2.1, quoted verbatim in docs/alpha/ALIGN-1-DECISION-DOSSIER.md L491-492 and under the "Quoted rows" header of docs/alpha/verification/evidence-2026-08-01/align1-probe.mjs L325-331',
    frozen: true,
    note: 'The dossier calls the table "part of the frozen identity derivation (§13 — changing it is a major bump)".',
  }),
  PROVISIONAL_LOCAL: Object.freeze({
    id: 'PROVISIONAL_LOCAL',
    source: 'this module',
    frozen: false,
    note: 'The contract §7.2.1 text is not present in this repository. These rows are a local reading pinned by test, not a claim about the frozen table. Re-pin them when the contract text lands.',
  }),
});

// ---------------------------------------------------------------------------
// §3. Normalization primitives. Each returns { value, steps } so every derived
// key can show its work — §2.5 step 5 wants per-mapping evidence, and "it
// matched" is not evidence.
// ---------------------------------------------------------------------------

function stripWrapping(raw) {
  const steps = [];
  let s = String(raw);
  const trimmed = s.trim();
  if (trimmed !== s) steps.push('trim');
  s = trimmed;
  const noQuery = s.replace(/[?#].*$/, '');
  if (noQuery !== s) steps.push('strip_query_or_fragment');
  s = noQuery;
  const noSlash = s.replace(/\/+$/, '');
  if (noSlash !== s) steps.push('strip_trailing_slash');
  s = noSlash;
  return { value: s, steps };
}

function lowerHandle(handle, steps) {
  let h = handle;
  const noAt = h.replace(/^@+/, '');
  if (noAt !== h) steps.push('strip_leading_at');
  h = noAt;
  const lowered = h.toLowerCase();
  if (lowered !== h) steps.push('lowercase_handle');
  return lowered;
}

// FAIL-CLOSED NARROWING, not a contract claim. A first path segment that is a
// well-known non-profile route is not an account handle: two local accounts that
// both happen to store `instagram.com/explore` are not the same artist, and
// resolving that route would hand them one shared false identity. Refusing it
// can only ever move a row to `unresolved` (an under-merge the owner is asked
// about), never widen what converges. It is applied ONLY to a URL path segment
// that carried no `@` profile marker — a bare `username` field saying `music` is
// an operator statement about a handle and is left alone.
const NON_PROFILE_ROUTE_SEGMENTS = Object.freeze([
  'about', 'accounts', 'api', 'developers', 'direct', 'discover', 'download',
  'embed', 'explore', 'feed', 'foryou', 'help', 'home', 'legal', 'live',
  'login', 'logout', 'messages', 'notifications', 'oauth', 'p', 'pages',
  'privacy', 'reel', 'reels', 'search', 'settings', 'signup', 'stories',
  'tag', 'tags', 'terms', 'tracks', 'tv', 'upload',
]);
const NON_PROFILE_ROUTE_SET = new Set(NON_PROFILE_ROUTE_SEGMENTS);

// A handle-shaped platform: parse the profile URL with the platform's own quoted
// host pattern (which captures the final segment INCLUDING any leading `@`),
// drop the `@`, lowercase. Used by instagram (CONTRACT), tiktok (CONTRACT),
// soundcloud (PROVISIONAL).
function makeHandleNormalizer(hostPattern) {
  return function normalizeHandle(raw) {
    const { value, steps } = stripWrapping(raw);
    if (!value) return null;
    let segment = value;
    let fromUrl = false;
    const m = value.match(hostPattern);
    if (m) {
      steps.push('parse_profile_url');
      segment = m[1];
      fromUrl = true;
    } else if (/^https?:\/\//i.test(value) || value.includes('/')) {
      // A URL we do not recognize is NOT a handle. Guessing here is how a
      // shortlink, a post permalink or a reserved route becomes a fake account
      // identity.
      return null;
    }
    const markedAsProfile = segment.startsWith('@');
    const handle = lowerHandle(segment, steps);
    if (!/^[a-z0-9._-]{1,60}$/.test(handle)) return null;
    if (fromUrl && !markedAsProfile && NON_PROFILE_ROUTE_SET.has(handle)) {
      steps.push('refuse_non_profile_route');
      return null;
    }
    steps.push('emit_user_form');
    return { external_key: `user:${handle}`, steps };
  };
}

// Contract §7.2.1 spotify rule, quoted: "22-char id from
// `open.spotify.com/artist/<id>`, `spotify:artist:<id>`, or bare id".
//
// The base62 id is NEVER case-folded. Spotify ids are case-sensitive, so
// lowercasing one would collide two genuinely distinct artists into a single
// cloud identity — the exact failure this whole unit exists to prevent. Only
// the URL scaffolding around the id is matched case-insensitively.
function normalizeSpotify(raw) {
  const { value, steps } = stripWrapping(raw);
  if (!value) return null;
  const urlMatch = value.match(/^(?:https?:\/\/)?(?:www\.)?open\.spotify\.com\/artist\/([A-Za-z0-9]{22})$/i);
  if (urlMatch) {
    steps.push('parse_open_spotify_artist_url_case_insensitive_scaffolding');
    steps.push('emit_artist_form');
    return { external_key: `artist:${urlMatch[1]}`, steps };
  }
  const uriMatch = value.match(/^spotify:artist:([A-Za-z0-9]{22})$/i);
  if (uriMatch) {
    steps.push('parse_spotify_uri');
    steps.push('emit_artist_form');
    return { external_key: `artist:${uriMatch[1]}`, steps };
  }
  const bareMatch = value.match(/^([A-Za-z0-9]{22})$/);
  if (bareMatch) {
    steps.push('accept_bare_22_char_id');
    steps.push('emit_artist_form');
    return { external_key: `artist:${bareMatch[1]}`, steps };
  }
  return null;
}

// PROVISIONAL. Channel ids are `UC` + 22 base64url chars and are case
// sensitive.
//
// OG-3 (adjudicated 2026-08-05): THE `user:<handle>` BRANCH IS DELETED.
// ----------------------------------------------------------------------
// It used to accept `youtube.com/@handle` and a bare `@handle` and emit
// `user:<handle>`, `resolved: true`, `eligible`. Google states that after a
// handle change "the handle will become available for other users to select as
// their handle" (support.google.com/youtube/answer/15920820) — the identifier
// is RECYCLED TO A STRANGER. A recycled identifier keying a `subject_ref` is an
// active over-merge vector, not a theoretical one, and `subject_ref` is also
// the tombstone/dedup join key, so there is no repair path once cloud rows
// exist. The branch was also an under-merge vector in the other direction: the
// same channel yielded `channel:UC…` or `user:<handle>` depending on which
// field a device happened to hold.
//
// The cloud precondition for deleting it is DISCHARGED (director read-only
// probe 2026-08-05: `public.observations` total 1, zero `acct:youtube:%` refs),
// so nothing is orphaned. Deletion can only ever move rows to `local_only` —
// it never widens what converges.
//
// FORBIDDEN SHORTCUT, recorded so it cannot be rediscovered: prepending `@` to
// a bare stored username would flip the live rows to `eligible` with no capture
// run and no owner gate. It mints a recycled-identifier key. It is banned, and
// tests/identity-census.test.js pins that it does not resolve.
function normalizeYoutube(raw) {
  const { value, steps } = stripWrapping(raw);
  if (!value) return null;
  const channelMatch = value.match(/^(?:(?:https?:\/\/)?(?:www\.)?youtube\.com\/channel\/)?(UC[A-Za-z0-9_-]{22})$/i);
  // The `/i` above exists only to tolerate scheme/host casing
  // (`HTTPS://WWW.YouTube.com/…`); it must not relax the case-sensitive
  // channel-id itself, so the captured group is re-validated verbatim against
  // the PROVISIONAL_LOCAL format (OPAQUE_ID_FORMATS.youtube.pattern) before
  // acceptance. Without this, a lowercase `uc…` id would be admitted as a
  // distinct-but-invalid resolved identity — an over-merge against the
  // format's own "narrower, so it can only refuse, never admit" contract.
  if (channelMatch && OPAQUE_ID_FORMATS.youtube.pattern.test(channelMatch[1])) {
    steps.push('parse_channel_id');
    steps.push('emit_channel_form');
    return { external_key: `channel:${channelMatch[1]}`, steps };
  }
  return null;
}

// PROVISIONAL — `youtubemusic`, a SEPARATE base platform from `youtube`
// (OG-2 SEPARATE, adjudicated). Folding the two would assert that a YouTube
// Music Topic channel and an artist's main YouTube channel are one identity,
// which nothing in the repo or in any fetched document proves — an unprovable
// over-merge. `getBasePlatform` strips only `/_\d+$/`, so the two base
// platforms never fold, and `acct:youtubemusic:channel:<UC>` is structurally a
// different ref from `acct:youtube:channel:<UC>` even for the same token.
//
// Reusing `normalizeYoutube` here is not an option: its channel regex is
// anchored to `(?:www\.)?youtube\.com/channel/` and rejects the `music.` host
// outright, so both live rows would stay quarantined. A separate normalizer is
// a requirement, not a preference.
//
// Refusals baked in (each can only produce an under-merge): a bare non-UC
// token; any `music.youtube.com/@handle` form; an `MPLA`-prefixed browseId
// (OG-1b REFUSED — no capture path produces one); a lowercase `uc…`; a
// `/channel/UC…/videos` sub-route; any non-http(s) scheme.
function normalizeYoutubeMusic(raw) {
  const { value, steps } = stripWrapping(raw);
  if (!value) return null;
  const channelMatch = value.match(
    /^(?:(?:https?:\/\/)?(?:www\.|music\.)?youtube\.com\/channel\/)?(UC[A-Za-z0-9_-]{22})$/i
  );
  // Same discipline as `normalizeYoutube`: `/i` tolerates scheme/host casing
  // only, and the captured id is re-validated case-sensitively against the
  // platform's own PROVISIONAL format before acceptance.
  if (channelMatch && OPAQUE_ID_FORMATS.youtubemusic.pattern.test(channelMatch[1])) {
    steps.push('parse_music_channel_id');
    steps.push('emit_channel_form');
    return { external_key: `channel:${channelMatch[1]}`, steps };
  }
  return null;
}

// ---------------------------------------------------------------------------
// §3b. Field semantics.
//
// The five identity-bearing fields of a local platform slot, and what each one
// actually IS. Names and precedence come from the real shape
// (electron/v2/write-models/accounts.js `mirrorAccountsData`).
// ---------------------------------------------------------------------------

const FIELD_SEMANTIC = Object.freeze({
  HANDLE: 'handle',
  PROFILE_URL: 'profile_url',
  OPAQUE_PLATFORM_ID: 'opaque_platform_id',
});

const RAW_IDENTITY_FIELD_SEMANTICS = Object.freeze({
  externalId: FIELD_SEMANTIC.OPAQUE_PLATFORM_ID,
  username: FIELD_SEMANTIC.HANDLE,
  url: FIELD_SEMANTIC.PROFILE_URL,
  profileUrl: FIELD_SEMANTIC.PROFILE_URL,
  pageId: FIELD_SEMANTIC.OPAQUE_PLATFORM_ID,
});

// ---------------------------------------------------------------------------
// §3a. OPAQUE IDS ARE TAKEN VERBATIM OR NOT AT ALL (round-2 F1).
//
// Round 1 routed an opaque field through the platform's full normalizer and kept
// the hit only if it landed on an id-shaped external key. That still ran the
// URL-oriented transforms of §3 first, so `stripWrapping` deleted a `?…` suffix
// and a trailing `/` BEFORE the id was matched — and `<id>?x=1`, `<id>/` and the
// bare `<id>` all collapsed onto one subject_ref. Those are not three spellings
// of one opaque id: an opaque id is a byte string the platform assigned, and a
// value carrying a query string or a path separator is a URL, a truncation, or
// corruption. Rewriting it into a valid id is exactly the OVER-merge with no
// repair path (§N.1 §D/D8).
//
// So an `opaque_platform_id` field now takes NO url-oriented transform at all:
//   1. whitespace trim (the only edit — a value cannot be typed without it),
//   2. a STRUCTURAL FLOOR — the whole string must be one unbroken run of
//      `[A-Za-z0-9_-]`, so anything containing `/`, `?`, `#`, `:`, `.` or a
//      space is refused rather than trimmed down to something that passes,
//   3. a per-platform STRICT FORMAT check (below),
// and anything failing any of those is unresolved → `local:` → local_only.
// Case is never folded at any step.
//
// Each format states its own source. Where the repo carries no authoritative
// format, the row is marked PROVISIONAL and the assumption is written down; a
// provisional format is only ever allowed to be NARROWER than the structural
// floor, so the assumption can refuse more but never accept more.
// ---------------------------------------------------------------------------

const OPAQUE_ID_STRUCTURAL_FLOOR = /^[A-Za-z0-9_-]+$/;

const OPAQUE_ID_FORMATS = Object.freeze({
  spotify: Object.freeze({
    base_platform: 'spotify',
    external_key_prefix: 'artist:',
    external_key_form: 'artist:<id>',
    pattern: /^[A-Za-z0-9]{22}$/,
    pattern_text: '^[A-Za-z0-9]{22}$',
    format_provenance: 'CONTRACT_7_2_1',
    format_provisional: false,
    format_source: 'the quoted §7.2.1 spotify row states the format itself — "22-char id from `open.spotify.com/artist/<id>`, `spotify:artist:<id>`, or bare id" (docs/alpha/ALIGN-1-DECISION-DOSSIER.md L491-492). Base62, so no `_`/`-`, and never case-folded.',
    step: 'strict_opaque_format_spotify_base62_22',
  }),
  youtube: Object.freeze({
    base_platform: 'youtube',
    external_key_prefix: 'channel:',
    external_key_form: 'channel:<UC-id>',
    pattern: /^UC[A-Za-z0-9_-]{22}$/,
    pattern_text: '^UC[A-Za-z0-9_-]{22}$',
    format_provenance: 'PROVISIONAL_LOCAL',
    format_provisional: true,
    format_source: 'PROVISIONAL ASSUMPTION. No authoritative YouTube channel-id format is carried anywhere in this repository, so `UC` + 22 base64url characters is a local reading, pinned by test, and NOT a claim about the frozen table. It is strictly narrower than the structural floor `^[A-Za-z0-9_-]+$` this module would otherwise apply, so it can only refuse values, never admit them. Re-pin when the contract text lands.',
    step: 'strict_opaque_format_youtube_channel_uc_22_PROVISIONAL',
  }),
  // --- U3c additions (OG-1 YES / PROVISIONAL_LOCAL) ------------------------
  // Three new formats, each following the spotify/youtube shape exactly:
  // verbatim capture, whitespace-trim only, structural floor, then a strict
  // per-platform pattern NARROWER than the floor so it can only ever refuse.
  // No case folding, no URL stripping. None of them claims CONTRACT_7_2_1 —
  // the contract §7.2.1 text is still absent from this repository, so every
  // `format_source` below states the local assumption honestly.
  youtubemusic: Object.freeze({
    base_platform: 'youtubemusic',
    external_key_prefix: 'channel:',
    external_key_form: 'channel:<UC-id>',
    pattern: /^UC[A-Za-z0-9_-]{22}$/,
    pattern_text: '^UC[A-Za-z0-9_-]{22}$',
    format_provenance: 'PROVISIONAL_LOCAL',
    format_provisional: true,
    format_source: 'PROVISIONAL ASSUMPTION. A SEPARATE entry from `youtube` by owner adjudication OG-2 (SEPARATE), even though the observed values are ordinary YouTube UC channel ids: folding the two base platforms would assert that a YouTube Music Topic channel and an artist\'s main YouTube channel are one identity, which nothing in this repository or in any fetched document proves. Keeping the entries separate lets the two provenance notes diverge independently and keeps the failure mode an under-merge. `UC` + 22 base64url characters is a local reading pinned by test, strictly narrower than the structural floor, never case-folded, and NOT a claim about the frozen table.',
    step: 'strict_opaque_format_youtubemusic_channel_uc_22_PROVISIONAL',
  }),
  twitch: Object.freeze({
    base_platform: 'twitch',
    external_key_prefix: 'user_id:',
    external_key_form: 'user_id:<numeric>',
    pattern: /^[0-9]{1,20}$/,
    pattern_text: '^[0-9]{1,20}$',
    format_provenance: 'PROVISIONAL_LOCAL',
    format_provisional: true,
    format_source: 'PROVISIONAL ASSUMPTION. The Helix numeric user id is all-digits in every observed value and in every Helix response shape read in this repository (the login-lookup helper in electron/twitch/helix.js), but the official dev.twitch.tv reference pages carry NO explicit id-immutability guarantee — the strongest available statement is a Twitch Developer Forums answer whose staff status could not be independently confirmed. OG-8b RESOLVED: ecosystem corroboration is sufficient authority for a PROVISIONAL_LOCAL tier, backstopped by the OG-9(b) first-observed timestamp recorded beside every captured id. The prefix is `user_id:` and NOT `user:` (OG-1c RATIFIED): `user:` is already the LOGIN-derived form on instagram/tiktok/youtube/soundcloud, and a Twitch login is recyclable to a different human, so conflating the two vocabularies in a subject_ref would be a standing invitation to over-merge.',
    step: 'strict_opaque_format_twitch_user_id_numeric_PROVISIONAL',
  }),
  facebook: Object.freeze({
    base_platform: 'facebook',
    external_key_prefix: 'fbid:',
    external_key_form: 'fbid:<numeric>',
    pattern: /^[0-9]{5,25}$/,
    pattern_text: '^[0-9]{5,25}$',
    format_provenance: 'PROVISIONAL_LOCAL',
    format_provisional: true,
    format_source: 'PROVISIONAL ASSUMPTION, and the prefix is DELIBERATELY CLAIM-NEUTRAL (director amendment D-U3C-1, 2026-08-05). The dossier proposed `page:<numeric>` on the premise that the captured value is a Graph Page node id; the U3b probe captured every observed id from `fb://profile/` app-link markers, and the ids may be Meta APP-SCOPED ids rather than globally stable Page ids. `fbid:` claims only "a numeric facebook identifier", which the evidence does support, and stays valid if Page-ness is later proven — so no rename is ever forced on a key that is also the tombstone/dedup join key. A STRICT all-digits pattern is mandatory here and not merely tidy: `account_platforms.page_id` provably carries VANITY HANDLES today (the UI input is labelled "Page username or ID"), so without it a handle would be fed into an id-shaped key. NOTE: no facebook row lifts this campaign — OG-4 (Page vs personal profile) and the app-scoped-id hazard are open owner items.',
    step: 'strict_opaque_format_facebook_numeric_id_PROVISIONAL',
  }),
});

function makeOpaqueIdNormalizer(basePlatform) {
  const format = OPAQUE_ID_FORMATS[basePlatform];
  return function normalizeOpaqueId(raw) {
    const steps = [];
    const s = String(raw);
    const trimmed = s.trim();
    if (trimmed !== s) steps.push('trim_whitespace_only');
    if (trimmed === '') return null;
    // Floor first, so the refusal reason is legible even when the platform
    // format would also have rejected the value.
    if (!OPAQUE_ID_STRUCTURAL_FLOOR.test(trimmed)) return null;
    if (!format.pattern.test(trimmed)) return null;
    steps.push(format.step);
    steps.push('accept_opaque_id_verbatim');
    return { external_key: `${format.external_key_prefix}${trimmed}`, steps };
  };
}

function opaqueIdFormatRows() {
  return Object.keys(OPAQUE_ID_FORMATS).sort().map(platform => {
    const f = OPAQUE_ID_FORMATS[platform];
    return {
      base_platform: f.base_platform,
      external_key_form: f.external_key_form,
      accepted_format: f.pattern_text,
      format_provenance: f.format_provenance,
      format_provisional: f.format_provisional,
      format_source: f.format_source,
      normalization_step: f.step,
    };
  });
}

// ---------------------------------------------------------------------------
// §4. The table itself. Keyed by BASE platform (`instagram_2` → `instagram`);
// the config-slot suffix is device-local and never enters identity.
//
// `derive` is the field-semantics authorization: a null entry means the rule's
// own quoted text does not authorize that kind of field, and a slot carrying
// only such fields stays UNRESOLVED rather than being guessed at.
// ---------------------------------------------------------------------------

const instagramHandle = makeHandleNormalizer(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/(@?[^/]+)$/i);
// The quoted TikTok row parses `tiktok.com/@<u>` — the `@` is part of the rule,
// not decoration. Without it every reserved route (`/login`, `/explore`, …)
// parses as an account handle and any two accounts holding that route share one
// false identity.
const tiktokHandle = makeHandleNormalizer(/^(?:https?:\/\/)?(?:www\.)?tiktok\.com\/(@[^/]+)$/i);
const soundcloudHandle = makeHandleNormalizer(/^(?:https?:\/\/)?(?:www\.)?soundcloud\.com\/(@?[^/]+)$/i);

const EXTERNAL_KEY_RULES = Object.freeze({
  instagram: Object.freeze({
    form: 'user:<username>',
    provenance: 'CONTRACT_7_2_1',
    rule_text: 'username lowercased; strip `@`, parse `instagram.com/<u>`',
    // The quoted row authorizes a username and a profile URL. It says nothing
    // about `externalId` / `pageId`, which on Instagram hold opaque numeric ids;
    // lowercasing those as if they were handles is unauthorized and can collide.
    derive: Object.freeze({
      handle: instagramHandle,
      profile_url: instagramHandle,
      opaque_platform_id: null,
    }),
    unauthorized_field_note: 'the quoted row documents no id form, so `externalId`/`pageId` are left unresolved rather than case-folded as handles',
  }),
  spotify: Object.freeze({
    form: 'artist:<id>',
    provenance: 'CONTRACT_7_2_1',
    rule_text: '22-char id from `open.spotify.com/artist/<id>`, `spotify:artist:<id>`, or bare id',
    // "or bare id" is an explicit id form, so an opaque id field IS authorized
    // here — but only in the BARE form the row names, checked strictly and
    // never case-folded (§3a). A `profileUrl` may be a URL; an `externalId` may
    // not, and is not silently trimmed into one.
    derive: Object.freeze({
      handle: null,
      profile_url: normalizeSpotify,
      opaque_platform_id: makeOpaqueIdNormalizer('spotify'),
    }),
    unauthorized_field_note: 'the quoted row documents no username form, so a `username` field is left unresolved',
  }),
  tiktok: Object.freeze({
    form: 'user:<username>',
    provenance: 'CONTRACT_7_2_1',
    rule_text: 'username lowercased; strip `@`, parse `tiktok.com/@<u>`',
    // TikTok's `externalId` holds an `openid-…` value in this repository
    // (tests/connections-compound-platform.test.js:86-94). The quoted row
    // authorizes no id form, so it is never folded into `user:<handle>`.
    derive: Object.freeze({
      handle: tiktokHandle,
      profile_url: tiktokHandle,
      opaque_platform_id: null,
    }),
    unauthorized_field_note: 'TikTok `externalId` is an opaque `openid-…` value; the quoted row documents no id form, so it is left unresolved rather than lowercased as a username',
  }),
  youtube: Object.freeze({
    // OG-3: the `user:<handle>` alternative is GONE from the form, from the
    // rule text, and from `derive.handle`. A YouTube handle is recycled to a
    // stranger after release (Google's own statement), so it can never key an
    // identity. `handle: null` means a slot holding only a username — with or
    // without an `@` — goes unresolved on `no_rule_authorized_field` instead
    // of minting a recycled key.
    form: 'channel:<UC-id>',
    provenance: 'PROVISIONAL_LOCAL',
    rule_text: 'UC-prefixed 24-char channel id from `youtube.com/channel/<id>` or bare; NO handle form is admitted',
    derive: Object.freeze({
      handle: null,
      profile_url: normalizeYoutube,
      // An opaque field takes the bare channel-id form only — case-preserving,
      // no URL scaffolding accepted. The 24-char shape is a PROVISIONAL local
      // assumption (§3a).
      opaque_platform_id: makeOpaqueIdNormalizer('youtube'),
    }),
    unauthorized_field_note: 'a YouTube handle is released back into the pool and re-selectable by a different channel, so `username` is left unresolved rather than folded into an identity key (OG-3); an opaque id field resolves only as a bare, case-preserved channel id matching the PROVISIONAL `^UC[A-Za-z0-9_-]{22}$` format, and a URL, a handle or anything carrying a separator is left unresolved',
  }),
  // --- U3c additions (OG-1 YES, all PROVISIONAL_LOCAL) --------------------
  youtubemusic: Object.freeze({
    form: 'channel:<UC-id>',
    provenance: 'PROVISIONAL_LOCAL',
    rule_text: 'UC-prefixed 24-char channel id from `music.youtube.com/channel/<id>`, `youtube.com/channel/<id>`, or bare; NO handle form exists',
    derive: Object.freeze({
      // Deliberate. YouTube Music artist pages are auto-generated Topic
      // channels with no handle form at all, so a bare non-UC token in
      // `username` is not a handle — it is an unparsed paste, and treating it
      // as identity would invent one.
      handle: null,
      profile_url: normalizeYoutubeMusic,
      opaque_platform_id: makeOpaqueIdNormalizer('youtubemusic'),
    }),
    unauthorized_field_note: 'YouTube Music artist pages are Topic channels with no handle form, so `username` is left unresolved rather than treated as a handle; an `MPLA`-prefixed browseId is refused (OG-1b REFUSED — no capture path produces one), as are a lowercase `uc…`, a `/channel/UC…` sub-route, and any non-http(s) scheme',
  }),
  twitch: Object.freeze({
    form: 'user_id:<numeric>',
    provenance: 'PROVISIONAL_LOCAL',
    rule_text: 'numeric Helix user id, bare, verbatim; the login is NEVER an identity input',
    derive: Object.freeze({
      // CRITICAL. Twitch holds an abandoned login for a minimum of six months
      // and may then return it to the pool — a login is reusable by a
      // DIFFERENT HUMAN BEING, so a login-keyed external_key could silently
      // re-point one subject_ref at another person.
      handle: null,
      // CRITICAL. `twitch.tv/<login>` is the login again, wearing a URL.
      profile_url: null,
      opaque_platform_id: makeOpaqueIdNormalizer('twitch'),
    }),
    unauthorized_field_note: 'a Twitch login can be released and re-registered by a different person, so `username` and `profile_url` are left unresolved rather than folded into an identity key; only a bare all-digits Helix user id in an opaque id field resolves, and a login, a profile URL, or anything carrying `/ ? # : .` or whitespace is refused rather than repaired',
  }),
  facebook: Object.freeze({
    form: 'fbid:<numeric>',
    provenance: 'PROVISIONAL_LOCAL',
    rule_text: 'numeric facebook identifier, bare, verbatim; the vanity handle is NEVER an identity input',
    derive: Object.freeze({
      // CRITICAL (OG-5 REFUSED AND RECORDED). A handle-derived facebook key
      // would resolve all three live slots instantly with no capture run — the
      // same shape of false green as the youtube `@` shortcut. Meta deletes a
      // merged-away Page's username and removes that Page, so a handle-keyed
      // identity can silently point at a different real Page. The
      // instagram/tiktok CONTRACT_7_2_1 handle precedent does NOT transfer.
      handle: null,
      // CRITICAL. The scraper synthesizes `profile_url` as
      // `https://www.facebook.com/${pageId}` FROM THE OPERATOR'S OWN INPUT, so
      // a facebook profile_url normalizer would be re-reading the handle it
      // was given. That is not independent evidence.
      profile_url: null,
      opaque_platform_id: makeOpaqueIdNormalizer('facebook'),
    }),
    unauthorized_field_note: 'a facebook vanity handle is mutable and is DELETED on page merge, so `username` and `profile_url` are left unresolved and no handle-derived key is ever admitted (OG-5 REFUSED); `account_platforms.page_id` provably holds vanity handles today (the UI labels the field "Page username or ID"), so a non-numeric value is REFUSED, never coerced; and a personal-profile id is app-scoped rather than global, which is why the prefix claims only "a numeric facebook identifier" (D-U3C-1) and why no facebook row lifts while OG-4 and the app-scoped-id hazard are open',
  }),
  soundcloud: Object.freeze({
    form: 'user:<slug>',
    provenance: 'PROVISIONAL_LOCAL',
    rule_text: 'slug lowercased; parse `soundcloud.com/<slug>`',
    derive: Object.freeze({
      handle: soundcloudHandle,
      profile_url: soundcloudHandle,
      opaque_platform_id: null,
    }),
    unauthorized_field_note: 'the row documents no id form, so `externalId`/`pageId` are left unresolved rather than case-folded as slugs',
  }),
});

// Platforms in the canonical list with NO rule above. Named explicitly so the
// absence is a visible, tested fact rather than an accident of omission —
// "Convergence claims hold only for platforms with a rule in this table".
const PLATFORMS_WITHOUT_RULE = Object.freeze(
  [...PLATFORM_SET].filter(p => !Object.prototype.hasOwnProperty.call(EXTERNAL_KEY_RULES, p)).sort()
);

// Which of the five raw fields a rule authorizes, derived from `derive` so the
// table and the behavior cannot drift apart.
function authorizedFieldsFor(rule) {
  return RAW_IDENTITY_FIELDS.filter(field => Boolean(rule.derive[RAW_IDENTITY_FIELD_SEMANTICS[field]]));
}

function normalizationTableRows() {
  return Object.keys(EXTERNAL_KEY_RULES).sort().map(platform => ({
    base_platform: platform,
    form: EXTERNAL_KEY_RULES[platform].form,
    provenance: EXTERNAL_KEY_RULES[platform].provenance,
    rule_text: EXTERNAL_KEY_RULES[platform].rule_text,
    authorized_fields: authorizedFieldsFor(EXTERNAL_KEY_RULES[platform]),
    unauthorized_fields: RAW_IDENTITY_FIELDS.filter(
      field => !EXTERNAL_KEY_RULES[platform].derive[RAW_IDENTITY_FIELD_SEMANTICS[field]]
    ),
  }));
}

// ---------------------------------------------------------------------------
// §5. Raw-identity extraction from a local platform config.
//
// The candidate fields and their names are taken from the REAL local shape, not
// invented: electron/v2/write-models/accounts.js `mirrorAccountsData` reads
// exactly `pc.username`, `pc.pageId`, `pc.externalId`, `pc.url || pc.profileUrl`
// off each `account.platforms[platformKey]` entry and writes them into
// account_platforms(username, page_id, external_id, profile_url).
//
// Precedence is declared, not incidental: an explicit external id outranks a
// mutable handle, which outranks a URL we have to parse.
// ---------------------------------------------------------------------------

const RAW_IDENTITY_FIELDS = Object.freeze(['externalId', 'username', 'url', 'profileUrl', 'pageId']);

function extractRawIdentities(platformConfig) {
  const out = [];
  if (!platformConfig || typeof platformConfig !== 'object') return out;
  for (const field of RAW_IDENTITY_FIELDS) {
    const value = platformConfig[field];
    if (typeof value === 'string' && value.trim() !== '') {
      out.push({ field, raw: value, semantic: RAW_IDENTITY_FIELD_SEMANTICS[field] });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// §6. Artist grouping. Case and whitespace are display noise; anything else is
// a different name and therefore a FUZZY question for the owner.
// ---------------------------------------------------------------------------

const ARTIST_GROUPING_NORMALIZATION = Object.freeze([
  'trim',
  'collapse_internal_whitespace',
  'lowercase',
]);

function artistGroupingKey(name) {
  return String(name == null ? '' : name).trim().replace(/\s+/g, ' ').toLowerCase();
}

// ---------------------------------------------------------------------------
// §7. Identity derivation for one (account, platform slot) pair.
// ---------------------------------------------------------------------------

const UNRESOLVED_REASONS = Object.freeze({
  NO_RULE_FOR_PLATFORM: 'no_rule_for_platform',
  NO_EXTERNAL_IDENTITY: 'no_external_identity',
  NO_RULE_AUTHORIZED_FIELD: 'no_rule_authorized_field',
  UNPARSEABLE_EXTERNAL_IDENTITY: 'unparseable_external_identity',
});

function deriveIdentity(accountId, accountName, platformKey, platformConfig) {
  const basePlatform = getBasePlatform(platformKey);
  const rule = EXTERNAL_KEY_RULES[basePlatform] || null;
  const candidates = extractRawIdentities(platformConfig);
  const authorized = rule
    ? candidates.filter(c => Boolean(rule.derive[c.semantic]))
    : [];
  const unauthorized = rule
    ? candidates.filter(c => !rule.derive[c.semantic])
    : candidates;

  const base = {
    local_account_id: accountId,
    account_name: accountName,
    artist_grouping_key: artistGroupingKey(accountName),
    platform_key: platformKey,
    base_platform: basePlatform,
    candidate_fields: candidates.map(c => c.field),
    authorized_candidate_fields: authorized.map(c => c.field),
    // Named, not dropped: a reviewer can see exactly which raw field the rule
    // declined to touch, and why the row may therefore be unresolved.
    unauthorized_candidate_fields: unauthorized.map(c => ({ field: c.field, field_semantic: c.semantic })),
  };

  const unresolved = (reason, rawIdentity) => Object.assign(base, {
    resolved: false,
    external_key: null,
    subject_ref: `local:${accountId}`,
    sync_eligibility: 'local_only',
    unresolved_reason: reason,
    evidence: {
      matched_field: null,
      matched_field_semantic: null,
      raw_identity: rawIdentity,
      normalization_steps: [],
      rule_form: rule ? rule.form : null,
      rule_provenance: rule ? rule.provenance : null,
    },
  });

  if (!rule) return unresolved(UNRESOLVED_REASONS.NO_RULE_FOR_PLATFORM, null);
  if (candidates.length === 0) return unresolved(UNRESOLVED_REASONS.NO_EXTERNAL_IDENTITY, null);
  // Fields exist, but none of a KIND this rule's quoted text authorizes. The row
  // stays local: an opaque id is not a username, and pretending otherwise is the
  // over-merge this module exists to prevent.
  if (authorized.length === 0) {
    return unresolved(UNRESOLVED_REASONS.NO_RULE_AUTHORIZED_FIELD, candidates[0].raw);
  }

  for (const candidate of authorized) {
    const hit = rule.derive[candidate.semantic](candidate.raw);
    if (hit) {
      return Object.assign(base, {
        resolved: true,
        external_key: hit.external_key,
        subject_ref: `acct:${basePlatform}:${hit.external_key}`,
        sync_eligibility: 'eligible',
        unresolved_reason: null,
        evidence: {
          matched_field: candidate.field,
          matched_field_semantic: candidate.semantic,
          raw_identity: candidate.raw,
          normalization_steps: hit.steps,
          rule_form: rule.form,
          rule_provenance: rule.provenance,
        },
      });
    }
  }

  return unresolved(UNRESOLVED_REASONS.UNPARSEABLE_EXTERNAL_IDENTITY, authorized[0].raw);
}

// ---------------------------------------------------------------------------
// §7a. "Does this raw VALUE carry a resolvable external identity?"
//
// `deriveIdentity` asks the question of a SLOT: it reads the five fields in
// precedence order and honours each field's semantic. This asks it of a single
// string, against every semantic the platform's rule authorizes, and it exists
// for exactly one caller-shape: the NEVER-CLOBBER guard.
//
// A backfill that overwrites a stored value is safe only if the value it
// destroys was not itself an identity anchor. The stored value's FIELD does not
// settle that — the live shape proves it: both `youtubemusic` rows hold
// `music.youtube.com/channel/UC…` in `username`, a HANDLE-semantic field, while
// the only rule branch that can read it is the PROFILE_URL normalizer. A guard
// that only asked "would this field derive a key?" would answer no and let the
// scrape's display name erase the sole identity anchor on the device.
//
// So the question is asked of the value against ALL authorized semantics, and
// the answer is used only ever to REFUSE a write. Widening what this returns
// can only make the guard more protective; it never admits an identity, because
// nothing here reaches `subject_ref` — `deriveIdentity` remains the single
// derivation, and the semantics it honours are unchanged.
function deriveExternalKeyFromValue(platformKeyOrBase, rawValue) {
  const basePlatform = getBasePlatform(platformKeyOrBase);
  const rule = EXTERNAL_KEY_RULES[basePlatform] || null;
  if (!rule) return null;
  if (typeof rawValue !== 'string' || rawValue.trim() === '') return null;
  const semantics = [
    FIELD_SEMANTIC.OPAQUE_PLATFORM_ID,
    FIELD_SEMANTIC.PROFILE_URL,
    FIELD_SEMANTIC.HANDLE,
  ];
  for (const semantic of semantics) {
    const normalizer = rule.derive[semantic];
    if (!normalizer) continue;
    const hit = normalizer(rawValue);
    if (hit) {
      return {
        base_platform: basePlatform,
        external_key: hit.external_key,
        subject_ref: `acct:${basePlatform}:${hit.external_key}`,
        matched_field_semantic: semantic,
        normalization_steps: hit.steps,
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// §7b. PROOF OBLIGATIONS AND THE LIFT VERDICT (dossier §4.8).
//
// "Lifting the quarantine" means making `deriveIdentity` return `resolved:true`
// for a slot so the FUTURE observation emitter stamps `acct:…`/`eligible`
// instead of `local:<uuid>`/`local_only`. There is no legacy backlog to re-flip
// (`observations`/`sync_outbox`/`sync_pull_quarantine`/`subject_tombstones` are
// all 0 on Mac A), so nothing here loops over existing rows — it REPORTS
// whether a slot has earned a lift.
//
// The verdict is a CENSUS VERDICT, not a builder judgment. Each row carries the
// full obligation list with per-obligation observed evidence, and a row is
// `lift_recommended` only when EVERY obligation is satisfied. Any failure at
// all yields `owner_gate` NAMING the failing obligations. "It agrees on n=2",
// shape plausibility and corroboration count are not proof and cannot satisfy
// an obligation here.
// ---------------------------------------------------------------------------

// The four platforms this campaign is lifting. Every other platform either
// already had a rule and was never quarantined, or has no rule and takes the
// fail-closed `local:` fallback — neither is a lift decision.
const QUARANTINE_LIFT_PLATFORMS = Object.freeze(['facebook', 'twitch', 'youtube', 'youtubemusic']);

const PROOF_OBLIGATION = Object.freeze({
  RULE_EXISTS: 'rule_exists_for_base_platform',
  IDENTITY_RESOLVES: 'identity_resolves_to_an_external_key',
  ID_FORMAT_STRICT: 'captured_id_matches_the_strict_platform_format_unmodified',
  PROVENANCE_MARKER: 'capture_provenance_marker_present_on_the_recorded_id',
  INDEPENDENT_RUNS: 'captured_in_at_least_2_independent_runs_on_separate_days',
  PAYLOAD_AGREEMENT: 'every_recorded_payload_carries_one_byte_identical_id',
  STORED_MATCHES_PAYLOAD: 'stored_identity_matches_every_recorded_payload_id',
  NO_ID_COLLISION: 'no_cross_account_or_cross_platform_id_collision',
  FIRST_OBSERVED_AT: 'first_observed_at_recorded_beside_the_captured_id',
  WRITTEN_THROUGH_WRITE_MODEL: 'identity_written_through_the_accounts_json_write_model',
  YTM_URL_EQUALITY: 'youtubemusic_artist_id_equals_the_profile_url_channel_id_on_every_recorded_payload',
  OG_11: 'OG-11_youtubemusic_artist_id_is_an_independent_observation_not_an_echo_of_operator_input',
  OG_8A: 'OG-8a_owner_confirms_twitch_channel_continuity',
  OG_4: 'OG-4_facebook_page_versus_personal_profile_distinguished',
  OG_5: 'OG-5_facebook_handle_derivation_refusal_recorded',
  FB_APP_SCOPED: 'FB-APP-SCOPED-ID_captured_facebook_id_proven_globally_stable_not_app_scoped',
});

const COMMON_OBLIGATIONS = Object.freeze([
  PROOF_OBLIGATION.RULE_EXISTS,
  PROOF_OBLIGATION.IDENTITY_RESOLVES,
  PROOF_OBLIGATION.ID_FORMAT_STRICT,
  PROOF_OBLIGATION.PROVENANCE_MARKER,
  PROOF_OBLIGATION.PAYLOAD_AGREEMENT,
  PROOF_OBLIGATION.STORED_MATCHES_PAYLOAD,
  PROOF_OBLIGATION.NO_ID_COLLISION,
  PROOF_OBLIGATION.FIRST_OBSERVED_AT,
  PROOF_OBLIGATION.WRITTEN_THROUGH_WRITE_MODEL,
]);

const OBLIGATIONS_BY_PLATFORM = Object.freeze({
  twitch: Object.freeze([
    ...COMMON_OBLIGATIONS,
    PROOF_OBLIGATION.INDEPENDENT_RUNS,
    PROOF_OBLIGATION.OG_8A,
  ]),
  youtube: Object.freeze([
    ...COMMON_OBLIGATIONS,
    PROOF_OBLIGATION.INDEPENDENT_RUNS,
  ]),
  youtubemusic: Object.freeze([
    ...COMMON_OBLIGATIONS,
    PROOF_OBLIGATION.YTM_URL_EQUALITY,
    PROOF_OBLIGATION.OG_11,
  ]),
  facebook: Object.freeze([
    ...COMMON_OBLIGATIONS,
    PROOF_OBLIGATION.INDEPENDENT_RUNS,
    PROOF_OBLIGATION.OG_4,
    PROOF_OBLIGATION.OG_5,
    PROOF_OBLIGATION.FB_APP_SCOPED,
  ]),
});

// Gates an OWNER can discharge by affirmation, supplied via
// `options.ownerAffirmations`. An affirmation is a recorded owner answer, not a
// builder's confidence.
const OWNER_AFFIRMABLE_OBLIGATIONS = Object.freeze([
  PROOF_OBLIGATION.OG_8A,
  PROOF_OBLIGATION.OG_5,
]);

// TERRA R1 (MAJOR). An owner affirmation is SCOPED, never global by obligation.
//
// Round 1 took `ownerAffirmations` as a flat list of obligation ids and asked
// only "was this obligation named anywhere", so ONE recorded OG-8a answer
// discharged OG-8a on EVERY twitch row in the census — including slots the
// owner was never shown and ids they never saw. That is precisely the
// over-merge shape this module refuses everywhere else: one human answer
// silently spent as authority over N distinct identities.
//
// The owner is asked ONE question about ONE account's ONE slot holding ONE
// captured id, so the recorded answer carries all four coordinates and binds
// only where all four match. The captured id is compared BYTE-FOR-BYTE against
// the id the row actually captured: an affirmation recorded against an id that
// has since changed is an answer to a question about a different identity, and
// it does not carry over.
//
// An entry that is not fully scoped — a bare obligation string, a missing or
// blank field, an obligation this census does not evaluate — is REFUSED by name
// (`E_OWNER_AFFIRMATION_UNSCOPED`). It is never silently dropped and never read
// as "applies to everything": a silent drop turns a recorded owner answer into
// a no-op, and a global read turns it into a blanket lift. Both are wrong; the
// only safe response to input this module cannot scope is to stop.
const OWNER_AFFIRMATION_FIELDS = Object.freeze([
  'obligation',
  'local_account_id',
  'platform_key',
  'captured_id',
]);

const OWNER_AFFIRMATION_SHAPE = Object.freeze({
  obligation: '<proof obligation id from PROOF_OBLIGATION>',
  local_account_id: '<accounts.json account id the owner was asked about>',
  platform_key: '<config platform slot key, e.g. "twitch" or "twitch_2">',
  captured_id: '<the id that slot captured, byte-for-byte, as shown to the owner>',
});

function normalizeOwnerAffirmations(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new IdentityCensusError(
      ERR.OWNER_AFFIRMATION_UNSCOPED,
      'options.ownerAffirmations must be an array of scoped owner affirmations',
      { received_type: Array.isArray(raw) ? 'array' : typeof raw, required_shape: OWNER_AFFIRMATION_SHAPE }
    );
  }
  const knownObligations = new Set(Object.values(PROOF_OBLIGATION));
  return raw.map((entry, index) => {
    const refuse = (reason) => {
      throw new IdentityCensusError(
        ERR.OWNER_AFFIRMATION_UNSCOPED,
        `owner affirmation at index ${index} is not scoped to one account, one slot and one captured id: ${reason}`,
        { index, entry: entry === undefined ? null : entry, required_shape: OWNER_AFFIRMATION_SHAPE }
      );
    };
    if (typeof entry === 'string') {
      refuse(
        `${JSON.stringify(entry)} is a bare obligation id. A global affirmation would discharge this gate on every row of the platform, not the one slot the owner answered about`
      );
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      refuse(`expected an object, got ${Array.isArray(entry) ? 'array' : String(entry === null ? 'null' : typeof entry)}`);
    }
    const out = {};
    for (const field of OWNER_AFFIRMATION_FIELDS) {
      const value = entry[field];
      if (typeof value !== 'string' || value.trim() === '') {
        refuse(`${field} must be a non-empty string, got ${JSON.stringify(value === undefined ? null : value)}`);
      }
      out[field] = value;
    }
    if (!knownObligations.has(out.obligation)) {
      refuse(`obligation ${JSON.stringify(out.obligation)} is not an obligation this census evaluates`);
    }
    return Object.freeze(out);
  });
}

// Does a recorded affirmation bind to THIS row's THIS obligation? All four
// coordinates must match, and the captured id must match byte-for-byte against
// the id this slot actually RECORDED. `mismatches` exists so a near-miss shows
// up in `observed` as a stated reason rather than as silence.
//
// TERRA R2 (HIGH): "byte-for-byte" is now literal on both sides. The recorded
// value is compared as recorded (`captured_id_recorded`, never the trimmed
// `captured_id`), and the affirmation's value is compared as supplied —
// `normalizeOwnerAffirmations` validates it but does not rewrite it. There is
// no preprocessing left anywhere on this path.
//
// The consequence is deliberate: if the recorded evidence itself carries
// whitespace, a clean affirmation simply does NOT bind and the row does not
// lift. That is correct. Whitespace on a recorded id is a capture-pipeline
// defect, and normalizing it here would launder the defect into a lift.
// `recordedIdAdvisory` makes sure it is NAMED instead.
function affirmationBindingFor(obligation, ctx) {
  const { row, evidence, affirmations } = ctx;
  const named = affirmations.filter(a => a.obligation === obligation);
  const mismatches = [];
  for (const a of named) {
    const reasons = [];
    if (a.local_account_id !== row.local_account_id) {
      reasons.push(`local_account_id ${JSON.stringify(a.local_account_id)} != ${JSON.stringify(row.local_account_id)}`);
    }
    if (a.platform_key !== row.platform_key) {
      reasons.push(`platform_key ${JSON.stringify(a.platform_key)} != ${JSON.stringify(row.platform_key)}`);
    }
    const recorded = evidence.captured_id_recorded;
    if (recorded === null) {
      reasons.push('this slot recorded no captured id, so no affirmation can bind to it');
    } else if (a.captured_id !== recorded) {
      reasons.push(
        `captured_id ${JSON.stringify(a.captured_id)} != the recorded ${JSON.stringify(recorded)} `
        + '(compared byte-for-byte, with no normalization on either side)'
      );
    }
    if (reasons.length === 0) return { bound: a, named, mismatches };
    mismatches.push(reasons.join(' and '));
  }
  return { bound: null, named, mismatches };
}

// TERRA R2. A recorded captured id that is not a PURE TOKEN — it carries
// leading or trailing whitespace, or it does not match the platform's own
// strict opaque format — is a defect in the CAPTURE PIPELINE, upstream of every
// judgment this module makes.
//
// The byte-exact binding above already refuses to lift on such a row, but
// refusing SILENTLY would leave a capture defect looking indistinguishable from
// an ordinary "awaiting owner affirmation" — the row would read as a paperwork
// gap rather than as broken evidence. So the fault is stated, in the row's own
// `observed` text, where whoever reads the verdict will see it.
function recordedIdAdvisory(evidence, format) {
  const recorded = evidence.captured_id_recorded;
  if (recorded === null) return null;
  const faults = [];
  if (recorded !== recorded.trim()) faults.push('it carries leading/trailing whitespace');
  if (format && !format.pattern.test(recorded)) faults.push(`it does not match ${format.pattern_text}`);
  if (faults.length === 0) return null;
  return `ADVISORY — the RECORDED captured id ${JSON.stringify(recorded)} is not a pure token: ${faults.join(' and ')}. `
    + 'That is a capture-pipeline defect in the evidence itself. It is reported here rather than normalized away, '
    + 'and an owner affirmation for the clean id cannot bind to it.';
}

// Gates NO input to this module can discharge, for this campaign. Both are
// facebook's, and together they are why a facebook row cannot lift here no
// matter what machinery lands: the U3b probe returned `fb://profile/`
// uniformly for all three slots and therefore did NOT distinguish Page from
// personal profile (OG-4), and the ids it captured arrive via app-link markers
// and may be Meta APP-SCOPED — "unique to the app and cannot be used by other
// apps" — which is not an identity that can converge across devices at all.
// Passing an owner affirmation for either is accepted as input and still does
// not satisfy it; the report says so in `observed`.
const NON_DISCHARGEABLE_OBLIGATIONS = Object.freeze([
  PROOF_OBLIGATION.OG_4,
  PROOF_OBLIGATION.FB_APP_SCOPED,
]);

const LIFT_VERDICT = Object.freeze({
  LIFT_RECOMMENDED: 'lift_recommended',
  OWNER_GATE: 'owner_gate',
  NOT_APPLICABLE: 'not_applicable_platform_was_never_quarantined',
});

function captureEvidenceKey(accountId, platformKey) {
  return `${accountId}::${platformKey}`;
}

const EMPTY_EVIDENCE = Object.freeze({
  captured_id: null,
  captured_id_recorded: null,
  capture_count: 0,
  independent_run_count: 0,
  distinct_captured_ids: Object.freeze([]),
  provenance_markers: Object.freeze([]),
  artist_id_sources: Object.freeze([]),
  artist_id_agrees_with_profile_url: null,
  first_observed_at: null,
  identity_write_path: null,
});

// `''` and `null` are ONE fact, not two (director amendment D-U3C-4):
// `youtubemusic.artist_id` keeps emitting `''` in the nothing-captured case
// under the ratified additive-only law, while twitch/youtube/facebook emit
// `null`. Reading `''` as "captured but empty" would make youtubemusic look
// captured on every run that captured nothing.
function presentId(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

// TERRA R2 (HIGH). `presentId` TRIMS, so `captured_id` is a normalized VIEW of
// the recorded evidence, not the evidence. Binding an owner affirmation against
// that view meant an answer recorded for `"104958212"` discharged OG-8a on a
// slot whose recorded captured id was `"104958212 "` — the owner's authority
// spent on a value they were never shown, which is the whole thing the
// byte-for-byte coordinate exists to prevent.
//
// So the RAW recorded string is carried alongside, untouched. Presence is still
// decided by the D-U3C-4 rule above (`''` and whitespace-only are ONE fact with
// `null`: nothing was captured), but when something WAS captured the recorded
// bytes are preserved exactly, and the affirmation binding compares against
// THOSE. See `affirmationBindingFor` and `recordedIdAdvisory`.
function recordedId(value) {
  return presentId(value) === null ? null : value;
}

function normalizeEvidence(raw) {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_EVIDENCE };
  const list = v => (Array.isArray(v) ? v.filter(x => x != null).map(String) : []);
  return {
    captured_id: presentId(raw.captured_id),
    captured_id_recorded: recordedId(raw.captured_id),
    capture_count: Number.isFinite(raw.capture_count) ? raw.capture_count : 0,
    independent_run_count: Number.isFinite(raw.independent_run_count) ? raw.independent_run_count : 0,
    distinct_captured_ids: [...new Set(list(raw.distinct_captured_ids).filter(v => presentId(v)))].sort(),
    provenance_markers: [...new Set(list(raw.provenance_markers))].sort(),
    artist_id_sources: [...new Set(list(raw.artist_id_sources))].sort(),
    artist_id_agrees_with_profile_url:
      typeof raw.artist_id_agrees_with_profile_url === 'boolean' ? raw.artist_id_agrees_with_profile_url : null,
    first_observed_at: presentId(raw.first_observed_at),
    identity_write_path: presentId(raw.identity_write_path),
  };
}

// Collision index over the whole census: an id TOKEN (the external_key with its
// platform prefix removed) that appears under two different base platforms is a
// collision, and so is one external_key held by two distinct local accounts.
// The cross-platform half is the guard against the specific fabricated match
// the dossier refuses by name — copying a `youtubemusic` Topic-channel UC id
// into a `youtube` slot.
function buildCollisionIndex(rows) {
  const byExternalKey = new Map();
  const byIdToken = new Map();
  for (const row of rows) {
    if (!row.resolved) continue;
    const key = `${row.base_platform}::${row.external_key}`;
    if (!byExternalKey.has(key)) byExternalKey.set(key, new Set());
    byExternalKey.get(key).add(row.local_account_id);
    const token = String(row.external_key).replace(/^[a-z_]+:/, '');
    if (!byIdToken.has(token)) byIdToken.set(token, new Set());
    byIdToken.get(token).add(row.base_platform);
  }
  return { byExternalKey, byIdToken };
}

function evaluateObligation(obligation, ctx) {
  const { row, evidence, collisions, format } = ctx;
  const yes = observed => ({ satisfied: true, observed });
  const no = observed => ({ satisfied: false, observed });

  // Scoping decides WHICH row an owner answer reaches. It never decides whether
  // an obligation is dischargeable at all: OG-4 and FB-APP-SCOPED-ID stay
  // non-dischargeable no matter how precisely an affirmation is addressed.
  if (NON_DISCHARGEABLE_OBLIGATIONS.includes(obligation)) {
    const { bound } = affirmationBindingFor(obligation, ctx);
    return no(bound
      ? 'an owner affirmation scoped to this account, slot and captured id was supplied and is RECORDED, but this gate is not dischargeable by input to the census: it needs evidence this campaign does not have'
      : 'open owner item; no evidence in this repository discharges it');
  }
  if (OWNER_AFFIRMABLE_OBLIGATIONS.includes(obligation)) {
    const { bound, named, mismatches } = affirmationBindingFor(obligation, ctx);
    // The advisory rides on THIS gate's observed text because this is the gate
    // whose outcome a malformed recorded id changes.
    const advisory = recordedIdAdvisory(evidence, format);
    const withAdvisory = text => (advisory ? `${text} — ${advisory}` : text);
    if (bound) {
      return yes(withAdvisory(`discharged by a recorded owner affirmation scoped to ${bound.local_account_id} / ${bound.platform_key} at captured id ${JSON.stringify(bound.captured_id)}`));
    }
    return no(withAdvisory(named.length === 0
      ? 'awaiting a recorded owner affirmation scoped to this account, slot and captured id'
      : `awaiting a recorded owner affirmation for THIS slot: ${named.length} recorded affirmation(s) name this obligation and none bind here — ${mismatches.join(' | ')}`));
  }

  switch (obligation) {
    case PROOF_OBLIGATION.RULE_EXISTS:
      return Object.prototype.hasOwnProperty.call(EXTERNAL_KEY_RULES, row.base_platform)
        ? yes(`EXTERNAL_KEY_RULES.${row.base_platform} present`)
        : no(`no EXTERNAL_KEY_RULES row for ${row.base_platform}`);
    case PROOF_OBLIGATION.IDENTITY_RESOLVES:
      return row.resolved
        ? yes(`resolved to ${row.subject_ref} from ${row.evidence.matched_field}`)
        : no(`unresolved: ${row.unresolved_reason}`);
    case PROOF_OBLIGATION.ID_FORMAT_STRICT: {
      if (!format) return no(`no strict opaque format is defined for ${row.base_platform}`);
      const token = row.resolved ? String(row.external_key).replace(format.external_key_prefix, '') : null;
      if (!token) return no('no external_key to check');
      return format.pattern.test(token)
        ? yes(`matches ${format.pattern_text} verbatim, never case-folded`)
        : no(`does not match ${format.pattern_text}`);
    }
    case PROOF_OBLIGATION.PROVENANCE_MARKER:
      return evidence.provenance_markers.length > 0
        ? yes(`markers: ${evidence.provenance_markers.join(', ')}`)
        : no('no capture provenance marker recorded; a marker-less id is undischargeable');
    case PROOF_OBLIGATION.INDEPENDENT_RUNS:
      return evidence.independent_run_count >= 2
        ? yes(`${evidence.independent_run_count} independent runs on separate days`)
        : no(`${evidence.independent_run_count} independent run(s); 2 required`);
    case PROOF_OBLIGATION.PAYLOAD_AGREEMENT: {
      if (evidence.capture_count < 1) return no('no recorded payload carries an id');
      // Carried here as well as on the owner gate: PAYLOAD_AGREEMENT is a
      // COMMON obligation, so this is the one place the advisory is guaranteed
      // to appear on EVERY quarantine-lift row, including the platforms that
      // have no owner-affirmable gate at all.
      const advisory = recordedIdAdvisory(evidence, format);
      const state = evidence.distinct_captured_ids.length === 1
        ? { ok: true, text: `${evidence.capture_count} payload(s), 1 distinct id` }
        : { ok: false, text: `${evidence.distinct_captured_ids.length} distinct ids across ${evidence.capture_count} payload(s)` };
      const text = advisory ? `${state.text} — ${advisory}` : state.text;
      return state.ok ? yes(text) : no(text);
    }
    case PROOF_OBLIGATION.STORED_MATCHES_PAYLOAD: {
      if (!row.resolved) return no('nothing stored resolves, so there is nothing to compare');
      if (!evidence.captured_id) return no('no captured id recorded to compare the stored identity against');
      const token = format ? String(row.external_key).replace(format.external_key_prefix, '') : null;
      if (token !== evidence.captured_id) {
        return no(`stored ${JSON.stringify(token)} != captured ${JSON.stringify(evidence.captured_id)}`);
      }
      return evidence.distinct_captured_ids.every(v => v === token)
        ? yes('stored identity is byte-identical to every recorded payload id')
        : no('a recorded payload carries an id different from the stored identity');
    }
    case PROOF_OBLIGATION.NO_ID_COLLISION: {
      if (!row.resolved) return no('unresolved rows carry no id to collide');
      const holders = collisions.byExternalKey.get(`${row.base_platform}::${row.external_key}`) || new Set();
      if (holders.size > 1) return no(`external_key held by ${holders.size} distinct local accounts`);
      const token = String(row.external_key).replace(/^[a-z_]+:/, '');
      const platforms = collisions.byIdToken.get(token) || new Set();
      if (platforms.size > 1) {
        return no(`the same id token resolves on ${[...platforms].sort().join(' and ')} — a cross-platform collision is a hard stop, never an auto-merge`);
      }
      return yes('one local account, one base platform');
    }
    case PROOF_OBLIGATION.FIRST_OBSERVED_AT:
      return evidence.first_observed_at
        ? yes(`first observed ${evidence.first_observed_at}`)
        : no('no first-observed timestamp recorded; id reuse after deletion would be undetectable (OG-9b)');
    case PROOF_OBLIGATION.WRITTEN_THROUGH_WRITE_MODEL:
      return evidence.identity_write_path === 'accounts_json'
        ? yes('written through accounts.json / pc.externalId, so the mirror carries it')
        : no(`identity_write_path=${JSON.stringify(evidence.identity_write_path)}; anything but accounts_json is erased by the next mirror pass`);
    case PROOF_OBLIGATION.YTM_URL_EQUALITY:
      return evidence.artist_id_agrees_with_profile_url === true
        ? yes('artist_id equals the profile_url channel id on every recorded payload')
        : no(`artist_id/profile_url equality is ${JSON.stringify(evidence.artist_id_agrees_with_profile_url)} across the recorded payloads`);
    case PROOF_OBLIGATION.OG_11:
      return evidence.artist_id_sources.includes('subscribe_button')
        ? yes('at least one capture sourced artist_id from the page\'s own subscribe button')
        : no(`artist_id_source ∈ [${evidence.artist_id_sources.join(', ') || 'none recorded'}]; without one 'subscribe_button' capture the id may be the operator's own input handed back`);
    default:
      return no('unknown obligation');
  }
}

function assessLiftVerdicts(rows, options) {
  const opts = options || {};
  const evidenceMap = (opts.captureEvidence && typeof opts.captureEvidence === 'object') ? opts.captureEvidence : {};
  const affirmations = normalizeOwnerAffirmations(opts.ownerAffirmations);
  const collisions = buildCollisionIndex(rows);

  return rows.map(row => {
    const base = {
      local_account_id: row.local_account_id,
      platform_key: row.platform_key,
      base_platform: row.base_platform,
      subject_ref: row.subject_ref,
      sync_eligibility: row.sync_eligibility,
    };
    if (!QUARANTINE_LIFT_PLATFORMS.includes(row.base_platform)) {
      return {
        ...base,
        verdict: LIFT_VERDICT.NOT_APPLICABLE,
        obligations: [],
        failing_obligations: [],
        owner_gate_reason: null,
        capture_evidence: null,
      };
    }
    const evidence = normalizeEvidence(evidenceMap[captureEvidenceKey(row.local_account_id, row.platform_key)]);
    const format = OPAQUE_ID_FORMATS[row.base_platform] || null;
    const list = OBLIGATIONS_BY_PLATFORM[row.base_platform] || COMMON_OBLIGATIONS;
    const obligations = list.map(obligation => {
      const result = evaluateObligation(obligation, { row, evidence, collisions, affirmations, format });
      return { obligation, satisfied: result.satisfied, observed: result.observed };
    }).sort((a, b) => a.obligation.localeCompare(b.obligation));
    const failing = obligations.filter(o => !o.satisfied).map(o => o.obligation);
    return {
      ...base,
      verdict: failing.length === 0 ? LIFT_VERDICT.LIFT_RECOMMENDED : LIFT_VERDICT.OWNER_GATE,
      obligations,
      failing_obligations: failing,
      owner_gate_reason: failing.length === 0
        ? null
        : `lift refused: ${failing.length} unmet proof obligation(s) — ${failing.join('; ')}`,
      capture_evidence: evidence,
    };
  }).sort((a, b) => (
    a.local_account_id.localeCompare(b.local_account_id)
    || a.platform_key.localeCompare(b.platform_key)
  ));
}

// ---------------------------------------------------------------------------
// §8. Census. Consumes an INJECTED dataset in the real accounts.json shape:
//
//   { revision: <int>, accounts: [ { id, name, revision?,
//       platforms: { <platformKey>: { enabled?, label?, username?, pageId?,
//                                     externalId?, url?/profileUrl?, ... } } } ] }
//
// verified against electron/store/accounts-store.js `_readAccountsRaw`
// (`Array.isArray(parsed.accounts)` + numeric `revision`) and
// electron/v2/write-models/accounts.js `mirrorAccountsData`
// (`account.id`, `account.name`, `Object.keys(account.platforms)`).
//
// Nothing in this function opens a file. The caller supplies the dataset.
// ---------------------------------------------------------------------------

// A tombstoned id is in one of exactly two states, and they are not the same
// fact. See the comment at the tombstone-only sweep below.
const TOMBSTONE_PRESENCE = Object.freeze({
  PRESENT: 'present_in_accounts_json',
  ABSENT: 'absent_from_accounts_json',
});

function sortIdentityRows(rows) {
  return rows.slice().sort((a, b) => (
    a.local_account_id.localeCompare(b.local_account_id)
    || a.platform_key.localeCompare(b.platform_key)
  ));
}

function censusAccounts(dataset, options) {
  const opts = options || {};
  const orgId = opts.orgId;
  if (typeof orgId !== 'string' || orgId.trim() === '') {
    throw new IdentityCensusError(ERR.ORG_ID_REQUIRED,
      'census requires an explicit org_id; identity is org-scoped and an unscoped census cannot be checked for cross-org collision');
  }
  if (!dataset || typeof dataset !== 'object' || !Array.isArray(dataset.accounts)) {
    throw new IdentityCensusError(ERR.DATASET_SHAPE,
      'dataset must be the accounts.json shape { accounts: [...] }',
      { received: dataset === null ? 'null' : typeof dataset });
  }

  // ROUND-2 F2. A duplicated local account id is a CORRUPT INPUT, not a
  // mergeable state, and the census refuses the whole report rather than
  // interpreting it. `addAccount` (electron/store/accounts-store.js L92-94)
  // throws `Account with id <id> already exists` under the accounts lock, so
  // the real store cannot produce this dataset. If the census accepted one
  // anyway, both rows would union through the single `acct#<id>` node of §9a's
  // component graph: two genuinely DISTINCT external identities would read as
  // one operator-linked account, the display-name-only guard would not fire,
  // and they would be silently parented to one proposed artist. That is the
  // over-merge with no repair path, manufactured entirely by the corruption —
  // so the only safe reading of a duplicate id is that the input is not
  // trustworthy. Fail closed, name the ids, refuse.
  const duplicateAccountIds = [];
  const idsSeenForValidation = new Set();
  for (const account of dataset.accounts) {
    if (!account || typeof account !== 'object' || !account.id) continue;
    const id = String(account.id);
    if (idsSeenForValidation.has(id)) duplicateAccountIds.push(id);
    else idsSeenForValidation.add(id);
  }
  if (duplicateAccountIds.length > 0) {
    const ids = [...new Set(duplicateAccountIds)].sort();
    throw new IdentityCensusError(ERR.DATASET_DUPLICATE_ACCOUNT_ID,
      `dataset carries ${ids.length} duplicated local account id(s) [${ids.join(', ')}]; accounts.json ids are unique by construction, so a duplicate is a corrupt dataset and the census refuses rather than unioning two rows into one operator-linked identity`,
      { duplicate_account_ids: ids });
  }

  const tombstoned = new Set(Array.isArray(opts.tombstonedAccountIds) ? opts.tombstonedAccountIds : []);

  const identities = [];
  const excluded = [];
  const accountRows = [];
  const platformCounts = {};
  const seenAccountIds = new Set();

  for (const account of dataset.accounts) {
    if (!account || typeof account !== 'object' || !account.id) continue;
    const accountId = String(account.id);
    seenAccountIds.add(accountId);
    const accountName = typeof account.name === 'string' ? account.name : '';
    const platformKeys = (account.platforms && typeof account.platforms === 'object')
      ? Object.keys(account.platforms).sort()
      : [];

    accountRows.push({
      local_account_id: accountId,
      account_name: accountName,
      artist_grouping_key: artistGroupingKey(accountName),
      platform_keys: platformKeys,
      tombstoned: tombstoned.has(accountId),
    });

    if (tombstoned.has(accountId)) {
      excluded.push({
        local_account_id: accountId,
        account_name: accountName,
        reason: 'tombstoned_local_account',
        dataset_presence: TOMBSTONE_PRESENCE.PRESENT,
        note: 'tombstoned AND still present in accounts.json — the crash window inside removeAccount (tombstone is written first, under the accounts lock, then the account is filtered out) or an id re-added under the same UUID, since nothing ever clears a tombstone. Excluded from every mapping proposal.',
      });
      continue;
    }

    for (const platformKey of platformKeys) {
      const row = deriveIdentity(accountId, accountName, platformKey, account.platforms[platformKey]);
      platformCounts[row.base_platform] = (platformCounts[row.base_platform] || 0) + 1;
      identities.push(row);
    }
  }

  // THE NORMAL POST-DELETE SHAPE. `removeAccount` (electron/store/accounts-store.js
  // L102-131) appends the id to tombstones.json and THEN filters it out of
  // accounts.json, so a normally-deleted account is a tombstone with no row in
  // the dataset at all. Inventorying only the tombstones whose accounts survive
  // would make every ordinary deletion invisible to the census — which is the
  // opposite of what §2.5 step 10's "deleted accounts" case asks for. These ids
  // carry no name and no platform slots (that data is gone), so they are
  // censused as excluded rows and are deliberately NOT given account rows or
  // artist groups: a blank name is not an artist.
  const tombstonedOnly = [...tombstoned].filter(id => !seenAccountIds.has(String(id))).map(String).sort();
  for (const accountId of tombstonedOnly) {
    excluded.push({
      local_account_id: accountId,
      account_name: null,
      reason: 'tombstoned_local_account',
      dataset_presence: TOMBSTONE_PRESENCE.ABSENT,
      note: 'the normal post-delete shape: removeAccount tombstoned the id and then removed it from accounts.json, so no name or platform slot survives to census. Excluded from every mapping proposal.',
    });
  }
  excluded.sort((a, b) => a.local_account_id.localeCompare(b.local_account_id));

  const sorted = sortIdentityRows(identities);

  // Duplicate clusters: same org + same normalized subject_ref, held by two or
  // more DISTINCT local account ids. Two slots on one account are not a
  // duplicate identity; two accounts are.
  const bySubject = new Map();
  for (const row of sorted) {
    if (!row.resolved) continue;
    if (!bySubject.has(row.subject_ref)) bySubject.set(row.subject_ref, []);
    bySubject.get(row.subject_ref).push(row);
  }

  const duplicateClusters = [];
  for (const [subjectRef, rows] of bySubject) {
    const accountIds = [...new Set(rows.map(r => r.local_account_id))].sort();
    if (accountIds.length < 2) continue;
    duplicateClusters.push({
      subject_ref: subjectRef,
      base_platform: rows[0].base_platform,
      external_key: rows[0].external_key,
      local_account_ids: accountIds,
      local_account_count: accountIds.length,
      platform_key_variants: [...new Set(rows.map(r => r.platform_key))].sort(),
      raw_identity_variants: [...new Set(rows.map(r => r.evidence.raw_identity))].sort(),
      artist_grouping_keys: [...new Set(rows.map(r => r.artist_grouping_key))].sort(),
    });
  }
  duplicateClusters.sort((a, b) => a.subject_ref.localeCompare(b.subject_ref));

  const artistGroups = {};
  for (const row of accountRows) {
    if (!artistGroups[row.artist_grouping_key]) artistGroups[row.artist_grouping_key] = [];
    artistGroups[row.artist_grouping_key].push(row.local_account_id);
  }
  const artists = Object.keys(artistGroups).sort().map(key => ({
    artist_grouping_key: key,
    local_account_ids: [...new Set(artistGroups[key])].sort(),
    name_variants: [...new Set(accountRows.filter(r => r.artist_grouping_key === key).map(r => r.account_name))].sort(),
  }));

  // §4.8. One verdict per identity row, computed from the row plus the
  // caller-injected capture evidence. Nothing here mutates an identity row or
  // changes what `deriveIdentity` returns — a lift is REPORTED, never applied.
  const liftVerdicts = assessLiftVerdicts(sorted, opts);

  return {
    org_id: orgId,
    dataset_revision: Number.isFinite(dataset.revision) ? dataset.revision : null,
    lift_verdicts: liftVerdicts,
    counts: {
      lift_recommended: liftVerdicts.filter(v => v.verdict === LIFT_VERDICT.LIFT_RECOMMENDED).length,
      lift_owner_gated: liftVerdicts.filter(v => v.verdict === LIFT_VERDICT.OWNER_GATE).length,
      lift_not_applicable: liftVerdicts.filter(v => v.verdict === LIFT_VERDICT.NOT_APPLICABLE).length,
      accounts: accountRows.length,
      accounts_tombstoned: excluded.length,
      accounts_tombstoned_absent_from_dataset: tombstonedOnly.length,
      identity_rows: sorted.length,
      resolved: sorted.filter(r => r.resolved).length,
      unresolved: sorted.filter(r => !r.resolved).length,
      distinct_subject_refs: bySubject.size,
      duplicate_clusters: duplicateClusters.length,
      artists: artists.length,
      base_platforms: Object.keys(platformCounts).length,
    },
    platform_counts: platformCounts,
    artists,
    accounts: accountRows.sort((a, b) => a.local_account_id.localeCompare(b.local_account_id)),
    identities: sorted,
    duplicate_clusters: duplicateClusters,
    excluded,
  };
}

// ---------------------------------------------------------------------------
// §9. Dry-run convergence.
//
// Match classes:
//   exact       — every local account in the cluster resolves to the SAME
//                 normalized external key AND agrees on the artist grouping
//                 key. Proposable without a question.
//   fuzzy       — same external key, DIFFERENT artist grouping keys (the
//                 renamed-artist case). The platform identity is one thing; the
//                 artist it hangs off is a judgement. §2.5 step 7: owner
//                 approval, every time. Never auto-merged.
//   unresolved  — no resolvable external identity. `local:` subject_ref,
//                 sync_eligibility local_only, MARKED and never guessed.
//
// Proposed refs are placeholders, not UUIDs (see header).
// ---------------------------------------------------------------------------

const MATCH_CLASS = Object.freeze({ EXACT: 'exact', FUZZY: 'fuzzy', UNRESOLVED: 'unresolved' });
const DECISION = Object.freeze({ PROPOSED: 'PROPOSED', FOR_OWNER_APPROVAL: 'FOR-OWNER-APPROVAL', MARKED: 'MARKED' });

// ---------------------------------------------------------------------------
// §9a. The ARTIST link is a second, separate decision.
//
// `match_class` answers "is this one external identity?". It is NOT the same
// question as "which artist does that identity hang off?", and conflating them
// is how a display name quietly becomes an identity. Three things make the
// artist link an owner question rather than a proposal:
//
//   NAME_DISAGREEMENT   one external identity, local accounts filed under
//                       different artist names (the renamed-artist case).
//   BLANK_NAME          no artist name at all. An empty grouping key is the
//                       absence of an answer, not an exact match on "".
//   DISPLAY_NAME_ONLY   two or more DISTINCT external identities that share
//                       nothing but a display name. Two Spotify ids both called
//                       "Nova Trine" may be one artist with two accounts or two
//                       artists with one name each; only the owner knows.
//
// The third needs a definition of "distinct". Identities that share a local
// account are connected BY THE OPERATOR: putting an Instagram slot and a
// Spotify slot on one local account row is an explicit local statement that
// they belong together, and the census is entitled to carry it. So identities
// are unioned across shared local account ids, and it is only when a name draws
// in MORE THAN ONE such component that the join rests on name equality alone —
// and that join is never made silently.
// ---------------------------------------------------------------------------

const ARTIST_AMBIGUITY = Object.freeze({
  NAME_DISAGREEMENT: 'name_disagreement_within_one_external_identity',
  BLANK_NAME: 'blank_artist_name',
  DISPLAY_NAME_ONLY: 'display_name_only_join_across_distinct_external_identities',
});

const ARTIST_AMBIGUITY_REASON = Object.freeze({
  [ARTIST_AMBIGUITY.NAME_DISAGREEMENT]: 'one external identity is held by local accounts filed under different artist names (renamed artist or a mis-filed slot)',
  [ARTIST_AMBIGUITY.BLANK_NAME]: 'the local account carries no artist name, so there is no grouping key an artist could be proposed from',
  [ARTIST_AMBIGUITY.DISPLAY_NAME_ONLY]: 'distinct external identities share only a display name and no local account, so parenting them to one artist would be a name-equality merge',
});

// Union-find over the bipartite graph { local_account_id ↔ subject_ref } of
// RESOLVED rows. Returns the component root for a subject_ref.
function identityComponentIndex(rows) {
  const parent = new Map();
  const find = (node) => {
    if (!parent.has(node)) parent.set(node, node);
    let root = node;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = node;
    while (parent.get(cur) !== cur) {
      const next = parent.get(cur);
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    // Deterministic merge direction: the lexicographically smaller root wins,
    // so the component ids do not depend on row order.
    if (ra < rb) parent.set(rb, ra); else parent.set(ra, rb);
  };
  for (const row of rows) {
    union(`acct#${row.local_account_id}`, `subj#${row.subject_ref}`);
  }
  return subjectRef => find(`subj#${subjectRef}`);
}

function proposedPlatformAccountRef(orgId, subjectRef) {
  return `proposed-platform-account:${orgId}:${subjectRef}`;
}

function proposedArtistRef(orgId, groupingKey) {
  return `proposed-artist:${orgId}:${groupingKey}`;
}

function resolveInstallId(accountId, options) {
  const byAccount = options.installIdByAccountId;
  if (byAccount && typeof byAccount === 'object'
      && Object.prototype.hasOwnProperty.call(byAccount, accountId)) {
    return byAccount[accountId];
  }
  return options.installId;
}

function convergeIdentities(census, options) {
  const opts = options || {};
  const orgId = census.org_id;

  const bySubject = new Map();
  const unresolvedRows = [];
  for (const row of census.identities) {
    if (!row.resolved) {
      unresolvedRows.push(row);
      continue;
    }
    if (!bySubject.has(row.subject_ref)) bySubject.set(row.subject_ref, []);
    bySubject.get(row.subject_ref).push(row);
  }

  const platformAccounts = [];
  const mappings = [];

  // Which identity component each subject belongs to, and how many distinct
  // components each artist grouping key would have to span (see §9a).
  const resolvedRows = census.identities.filter(r => r.resolved);
  const componentFor = identityComponentIndex(resolvedRows);
  const componentsByGroupingKey = new Map();
  for (const row of resolvedRows) {
    if (!componentsByGroupingKey.has(row.artist_grouping_key)) {
      componentsByGroupingKey.set(row.artist_grouping_key, new Set());
    }
    componentsByGroupingKey.get(row.artist_grouping_key).add(componentFor(row.subject_ref));
  }

  for (const subjectRef of [...bySubject.keys()].sort()) {
    const rows = bySubject.get(subjectRef);
    const accountIds = [...new Set(rows.map(r => r.local_account_id))].sort();
    const groupingKeys = [...new Set(rows.map(r => r.artist_grouping_key))].sort();
    const isFuzzy = groupingKeys.length > 1;
    const matchClass = isFuzzy ? MATCH_CLASS.FUZZY : MATCH_CLASS.EXACT;
    const paRef = proposedPlatformAccountRef(orgId, subjectRef);

    // The artist link is decided separately from the identity match, and any
    // one of these three is enough to make it the owner's call. Picking an
    // artist anyway — "most common", "first seen", "longest name" — would be an
    // auto-merge wearing a heuristic's coat.
    const ambiguityCodes = [];
    if (isFuzzy) ambiguityCodes.push(ARTIST_AMBIGUITY.NAME_DISAGREEMENT);
    if (!isFuzzy && groupingKeys[0] === '') ambiguityCodes.push(ARTIST_AMBIGUITY.BLANK_NAME);
    if (!isFuzzy && (componentsByGroupingKey.get(groupingKeys[0]) || new Set()).size > 1) {
      ambiguityCodes.push(ARTIST_AMBIGUITY.DISPLAY_NAME_ONLY);
    }
    const artistAmbiguous = ambiguityCodes.length > 0;
    const artistLinkDecision = artistAmbiguous ? DECISION.FOR_OWNER_APPROVAL : DECISION.PROPOSED;
    const decision = artistAmbiguous ? DECISION.FOR_OWNER_APPROVAL : DECISION.PROPOSED;
    const artistRef = artistAmbiguous ? null : proposedArtistRef(orgId, groupingKeys[0]);
    const ambiguityReason = artistAmbiguous
      ? ambiguityCodes.map(code => ARTIST_AMBIGUITY_REASON[code]).join('; ')
      : null;

    platformAccounts.push({
      proposed_platform_account_ref: paRef,
      proposed_artist_ref: artistRef,
      org_id: orgId,
      base_platform: rows[0].base_platform,
      external_key: rows[0].external_key,
      subject_ref: subjectRef,
      match_class: matchClass,
      artist_link_decision: artistLinkDecision,
      decision,
      requires_owner_approval: artistAmbiguous,
      auto_merge: false,
      local_account_ids: accountIds,
      local_account_count: accountIds.length,
      artist_grouping_keys: groupingKeys,
      artist_name_variants: [...new Set(rows.map(r => r.account_name))].sort(),
      artist_ambiguity_codes: ambiguityCodes,
      ambiguity_reason: ambiguityReason,
    });

    for (const row of rows) {
      const installId = resolveInstallId(row.local_account_id, opts);
      mappings.push({
        proposed_platform_account_ref: paRef,
        proposed_artist_ref: artistRef,
        org_id: orgId,
        local_account_id: row.local_account_id,
        platform_key: row.platform_key,
        base_platform: row.base_platform,
        subject_ref: subjectRef,
        external_key: row.external_key,
        install_id: installId === undefined ? null : installId,
        match_class: matchClass,
        artist_link_decision: artistLinkDecision,
        decision,
        requires_owner_approval: artistAmbiguous,
        artist_ambiguity_codes: ambiguityCodes,
        auto_merge: false,
        sync_eligibility: row.sync_eligibility,
        evidence: {
          matched_field: row.evidence.matched_field,
          matched_field_semantic: row.evidence.matched_field_semantic,
          raw_identity: row.evidence.raw_identity,
          normalization_steps: row.evidence.normalization_steps,
          rule_form: row.evidence.rule_form,
          rule_provenance: row.evidence.rule_provenance,
          artist_grouping_key: row.artist_grouping_key,
          artist_grouping_normalization: ARTIST_GROUPING_NORMALIZATION,
          matched_keys: ['org_id', 'base_platform', 'external_key'],
          platform_key_excluded_from_identity: true,
        },
      });
    }
  }

  mappings.sort((a, b) => (
    a.subject_ref.localeCompare(b.subject_ref)
    || a.local_account_id.localeCompare(b.local_account_id)
    || a.platform_key.localeCompare(b.platform_key)
  ));

  const artistMap = new Map();
  for (const pa of platformAccounts) {
    if (!pa.proposed_artist_ref) continue;
    if (!artistMap.has(pa.proposed_artist_ref)) {
      artistMap.set(pa.proposed_artist_ref, {
        proposed_artist_ref: pa.proposed_artist_ref,
        org_id: orgId,
        artist_grouping_key: pa.artist_grouping_keys[0],
        name_variants: [],
        proposed_platform_account_refs: [],
      });
    }
    const entry = artistMap.get(pa.proposed_artist_ref);
    entry.proposed_platform_account_refs.push(pa.proposed_platform_account_ref);
    entry.name_variants.push(...pa.artist_name_variants);
  }
  const artists = [...artistMap.values()]
    .map(a => ({
      ...a,
      name_variants: [...new Set(a.name_variants)].sort(),
      proposed_platform_account_refs: [...new Set(a.proposed_platform_account_refs)].sort(),
    }))
    .sort((a, b) => a.proposed_artist_ref.localeCompare(b.proposed_artist_ref));

  const unresolved = unresolvedRows.map(row => ({
    org_id: orgId,
    local_account_id: row.local_account_id,
    account_name: row.account_name,
    platform_key: row.platform_key,
    base_platform: row.base_platform,
    subject_ref: row.subject_ref,
    sync_eligibility: row.sync_eligibility,
    match_class: MATCH_CLASS.UNRESOLVED,
    decision: DECISION.MARKED,
    requires_owner_approval: false,
    auto_merge: false,
    unresolved_reason: row.unresolved_reason,
    proposed_platform_account_ref: null,
    proposed_artist_ref: null,
    note: 'fail-closed: no cloud mapping is proposed for an identity that cannot converge (contract §7.2 local: fallback, forced sync_eligibility local_only)',
  })).sort((a, b) => (
    a.local_account_id.localeCompare(b.local_account_id)
    || a.platform_key.localeCompare(b.platform_key)
  ));

  return {
    proposed_artists: artists,
    proposed_platform_accounts: platformAccounts,
    mappings,
    unresolved,
    excluded: census.excluded,
    counts: {
      proposed_artists: artists.length,
      proposed_platform_accounts: platformAccounts.length,
      mappings: mappings.length,
      exact_platform_accounts: platformAccounts.filter(p => p.match_class === MATCH_CLASS.EXACT).length,
      fuzzy_platform_accounts: platformAccounts.filter(p => p.match_class === MATCH_CLASS.FUZZY).length,
      artist_ambiguous_platform_accounts: platformAccounts.filter(p => p.artist_ambiguity_codes.length > 0).length,
      unresolved: unresolved.length,
      excluded: census.excluded.length,
      requires_owner_approval: platformAccounts.filter(p => p.requires_owner_approval).length,
    },
  };
}

// ---------------------------------------------------------------------------
// §10. Device tagging is a PRECONDITION of emitting, not a decoration.
//
// Breakdown v1.3 §2.5 step 11 / §N.1(a): "Local SQLite IDs never travel as
// cloud identifiers. They appear only inside account_links rows, and every such
// row is tagged with the writing device's install_id. A link row without an
// install_id is invalid; test that the constraint rejects it rather than
// trusting callers to supply it."
//
// So the check lives HERE, in the emitter, and it throws. A report that quietly
// dropped or defaulted an untagged row would be exactly the trust the amendment
// tells us not to extend to callers.
// ---------------------------------------------------------------------------

function assertEveryMappingRowIsDeviceTagged(mappings) {
  const untagged = [];
  mappings.forEach((row, index) => {
    const id = row.install_id;
    if (typeof id !== 'string' || id.trim() === '') {
      untagged.push({
        index,
        local_account_id: row.local_account_id,
        platform_key: row.platform_key,
        subject_ref: row.subject_ref,
        install_id: id === undefined ? null : id,
      });
    }
  });
  if (untagged.length > 0) {
    throw new IdentityCensusError(ERR.MAPPING_ROW_UNTAGGED,
      `${untagged.length} proposed mapping row(s) carry no install_id; §N.1(a) makes device tagging mandatory, so the report refuses to emit`,
      { untagged });
  }
}

// ---------------------------------------------------------------------------
// §11. Report builder + emitters.
//
// `generated_at` is INJECTED or null. This module consults no clock — that is
// what makes two runs byte-identical, and it is the same discipline the §2.7
// kernel keeps for `now`.
// ---------------------------------------------------------------------------

const REPORT_KIND = 'identity-census-convergence-dry-run';
const REPORT_VERSION = 1;

function buildReport(dataset, options) {
  const opts = options || {};
  const census = censusAccounts(dataset, opts);
  const convergence = convergeIdentities(census, opts);

  assertEveryMappingRowIsDeviceTagged(convergence.mappings);

  const fourDuplicateClusters = census.duplicate_clusters.filter(c => c.local_account_count >= 4);

  return {
    report_kind: REPORT_KIND,
    report_version: REPORT_VERSION,
    generated_at: typeof opts.generatedAt === 'string' ? opts.generatedAt : null,
    org_id: census.org_id,
    dataset_label: typeof opts.datasetLabel === 'string' ? opts.datasetLabel : null,
    dry_run: true,
    writes_performed: 'none',
    cloud_identity_minted: false,
    minting_precondition: 'admin/evidence-writer device only, after owner approval (breakdown v1.3 §2.5 step 12, §N.1 §D / D8). Every proposed_* ref below is a deterministic placeholder, not a cloud UUID.',
    normalization_table: {
      version: NORMALIZATION_TABLE_VERSION,
      rows: normalizationTableRows(),
      platforms_without_rule: PLATFORMS_WITHOUT_RULE,
      provenance: {
        CONTRACT_7_2_1: NORMALIZATION_TABLE_PROVENANCE.CONTRACT_7_2_1,
        PROVISIONAL_LOCAL: NORMALIZATION_TABLE_PROVENANCE.PROVISIONAL_LOCAL,
      },
      artist_grouping_normalization: ARTIST_GROUPING_NORMALIZATION,
      raw_identity_field_precedence: RAW_IDENTITY_FIELDS,
      raw_identity_field_semantics: RAW_IDENTITY_FIELD_SEMANTICS,
      opaque_id_formats: opaqueIdFormatRows(),
      opaque_id_structural_floor: OPAQUE_ID_STRUCTURAL_FLOOR.source,
      opaque_id_note: 'An `opaque_platform_id` field takes NO url-oriented transform: whitespace trim only, then the structural floor above, then the platform format. A value carrying a query string, a fragment, a trailing slash or any other separator is REFUSED, never rewritten into a valid id — `<id>?x=1` and `<id>/` are not spellings of `<id>`. Rows whose format_provisional is true carry a local assumption, not a contract claim.',
      field_semantics_note: 'A rule authorizes FIELD KINDS, not strings. A field whose semantic a rule does not authorize is never normalized, never case-folded and never guessed at — the row goes unresolved on no_rule_authorized_field. Under-merging is recoverable; over-merging two external identities is not.',
      non_profile_route_segments: NON_PROFILE_ROUTE_SEGMENTS,
      non_profile_route_note: 'LOCAL fail-closed narrowing, not a contract claim: a URL path segment that is a well-known non-profile route and carries no `@` profile marker is refused rather than resolved as a handle. It can only move rows to unresolved.',
      artist_ambiguity_codes: ARTIST_AMBIGUITY_REASON,
      quarantine_lift_platforms: QUARANTINE_LIFT_PLATFORMS,
      proof_obligations_by_platform: OBLIGATIONS_BY_PLATFORM,
      owner_affirmable_obligations: OWNER_AFFIRMABLE_OBLIGATIONS,
      non_dischargeable_obligations: NON_DISCHARGEABLE_OBLIGATIONS,
      lift_verdict_note: 'A lift verdict is a CENSUS VERDICT, not a builder judgment: a row is lift_recommended only when EVERY listed proof obligation is satisfied, and any failure yields owner_gate naming the failing obligations. Corroboration count, shape plausibility and "it agrees on n=2" satisfy nothing here. The obligations in non_dischargeable_obligations cannot be satisfied by any input this module accepts, which is why no facebook row lifts this campaign.',
    },
    census,
    convergence,
    summary: {
      counts: { ...census.counts, ...convergence.counts },
      four_duplicate_clusters: fourDuplicateClusters.map(c => ({
        subject_ref: c.subject_ref,
        local_account_count: c.local_account_count,
        local_account_ids: c.local_account_ids,
      })),
      requires_owner_approval: convergence.counts.requires_owner_approval,
      blocking_notes: [
        'DRY RUN — no mapping was persisted and no cloud identity was minted.',
        'Every fuzzy cluster is FOR-OWNER-APPROVAL; nothing here auto-merges.',
        'Unresolved identities are MARKED local_only and are never guessed.',
      ],
    },
  };
}

// Deterministic serializer: object keys sorted recursively, arrays kept in the
// order the builder computed (every array above is explicitly sorted). Two runs
// over one dataset therefore produce byte-identical output.
function stableStringify(value, indent) {
  const pad = indent == null ? 2 : indent;
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      const out = {};
      for (const key of Object.keys(node).sort()) out[key] = walk(node[key]);
      return out;
    }
    return node;
  };
  return `${JSON.stringify(walk(value), null, pad)}\n`;
}

function renderJsonReport(report) {
  return stableStringify(report);
}

function renderHumanSummary(report) {
  const c = report.summary.counts;
  const lines = [];
  lines.push(`IDENTITY CENSUS — CONVERGENCE DRY RUN (org ${report.org_id})`);
  lines.push(`  dataset:            ${report.dataset_label || '(unlabelled)'} revision=${report.census.dataset_revision}`);
  lines.push(`  dry_run:            ${report.dry_run}   writes=${report.writes_performed}   cloud_identity_minted=${report.cloud_identity_minted}`);
  lines.push('');
  lines.push('CENSUS');
  lines.push(`  local accounts:     ${c.accounts} (${c.accounts_tombstoned} tombstoned, excluded — ${c.accounts_tombstoned_absent_from_dataset} of them already removed from accounts.json)`);
  lines.push(`  identity rows:      ${c.identity_rows}  resolved=${c.resolved}  unresolved=${c.unresolved}`);
  lines.push(`  artists (grouped):  ${c.artists}        base platforms=${c.base_platforms}`);
  lines.push(`  duplicate clusters: ${c.duplicate_clusters}`);
  for (const cluster of report.census.duplicate_clusters) {
    lines.push(`    - ${cluster.subject_ref} ← ${cluster.local_account_count} local ids [${cluster.local_account_ids.join(', ')}]`);
  }
  for (const row of report.census.excluded) {
    lines.push(`    x ${row.local_account_id} — ${row.reason} (${row.dataset_presence})`);
  }
  lines.push('');
  lines.push('CONVERGENCE (proposals only)');
  lines.push(`  proposed artists:           ${c.proposed_artists}`);
  lines.push(`  proposed platform accounts: ${c.proposed_platform_accounts} (exact=${c.exact_platform_accounts} fuzzy=${c.fuzzy_platform_accounts})`);
  lines.push(`  proposed mapping rows:      ${c.mappings} (all device-tagged)`);
  lines.push(`  unresolved (local_only):    ${c.unresolved}`);
  lines.push(`  FOR-OWNER-APPROVAL:         ${c.requires_owner_approval}`);
  for (const pa of report.convergence.proposed_platform_accounts) {
    if (!pa.requires_owner_approval) continue;
    lines.push(`    ! ${pa.subject_ref} — names ${JSON.stringify(pa.artist_name_variants)} [${pa.artist_ambiguity_codes.join(', ')}] (${pa.ambiguity_reason})`);
  }
  for (const row of report.convergence.unresolved) {
    lines.push(`    ? ${row.local_account_id} / ${row.platform_key} → ${row.subject_ref} (${row.unresolved_reason})`);
  }
  lines.push('');
  lines.push('QUARANTINE LIFT VERDICTS (reported, never applied)');
  lines.push(`  lift_recommended: ${c.lift_recommended}   owner_gate: ${c.lift_owner_gated}   n/a: ${c.lift_not_applicable}`);
  for (const v of report.census.lift_verdicts) {
    if (v.verdict === LIFT_VERDICT.NOT_APPLICABLE) continue;
    const mark = v.verdict === LIFT_VERDICT.LIFT_RECOMMENDED ? '+' : '!';
    lines.push(`    ${mark} ${v.local_account_id} / ${v.platform_key} [${v.base_platform}] → ${v.verdict}`);
    for (const obligation of v.failing_obligations) lines.push(`        unmet: ${obligation}`);
  }
  lines.push('');
  for (const note of report.summary.blocking_notes) lines.push(`  NOTE: ${note}`);
  return `${lines.join('\n')}\n`;
}

module.exports = {
  ERR,
  IdentityCensusError,
  NORMALIZATION_TABLE_VERSION,
  NORMALIZATION_TABLE_PROVENANCE,
  EXTERNAL_KEY_RULES,
  OPAQUE_ID_FORMATS,
  OPAQUE_ID_STRUCTURAL_FLOOR,
  PLATFORMS_WITHOUT_RULE,
  RAW_IDENTITY_FIELDS,
  RAW_IDENTITY_FIELD_SEMANTICS,
  FIELD_SEMANTIC,
  NON_PROFILE_ROUTE_SEGMENTS,
  ARTIST_GROUPING_NORMALIZATION,
  ARTIST_AMBIGUITY,
  ARTIST_AMBIGUITY_REASON,
  TOMBSTONE_PRESENCE,
  UNRESOLVED_REASONS,
  MATCH_CLASS,
  DECISION,
  QUARANTINE_LIFT_PLATFORMS,
  PROOF_OBLIGATION,
  OBLIGATIONS_BY_PLATFORM,
  OWNER_AFFIRMABLE_OBLIGATIONS,
  OWNER_AFFIRMATION_FIELDS,
  OWNER_AFFIRMATION_SHAPE,
  NON_DISCHARGEABLE_OBLIGATIONS,
  LIFT_VERDICT,
  captureEvidenceKey,
  normalizeOwnerAffirmations,
  recordedIdAdvisory,
  assessLiftVerdicts,
  deriveExternalKeyFromValue,
  REPORT_KIND,
  REPORT_VERSION,
  normalizationTableRows,
  opaqueIdFormatRows,
  authorizedFieldsFor,
  artistGroupingKey,
  extractRawIdentities,
  deriveIdentity,
  censusAccounts,
  convergeIdentities,
  assertEveryMappingRowIsDeviceTagged,
  buildReport,
  stableStringify,
  renderJsonReport,
  renderHumanSummary,
};
