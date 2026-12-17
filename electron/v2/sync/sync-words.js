'use strict';

// electron/v2/sync/sync-words.js — release 18 sync safety net: the plain-English
// sentence for every sharing code a person can meet (the journal, the debug
// snapshot, the Team sheet). The words describe what happened and, where there
// is one, what to do, without engineering terms (tests/sync-words.test.js keeps
// words like "partition", "edition", "hash", "manifest" and "schema" out).
//
// wordsFor(code, { mode }) answers the sentence, or the generic one for an
// unknown code; mode 'warn' picks the warn-mode sentence (WORDS_WARN).

const WORDS = Object.freeze({
  // ---- sharing: building, sending and receiving the team's copy ------------
  E_EDITION_APPLY: 'This Mac could not take in the team\'s latest numbers. Nothing here was changed.',
  E_EDITION_ARGS: 'Sharing was asked to do something it does not understand. Nothing was changed.',
  E_EDITION_ARTIST_UNKNOWN: 'The team\'s copy names an artist this Mac does not know yet. It will try again after the artist list updates.',
  E_EDITION_BUILD: 'This Mac could not prepare its numbers for sharing. It will try again.',
  E_EDITION_BUNDLE_ORG: 'The team\'s artist list is being reorganized. Sharing waits until that finishes.',
  E_EDITION_BUSY: 'Sharing is already running. It will continue on its own.',
  E_EDITION_CHECK: 'A safety check on the shared numbers did not pass, so they were not used.',
  E_EDITION_COLLISION: 'Two copies of the same numbers disagreed. This Mac kept its own and will try again.',
  E_EDITION_COMPAT: 'The shared numbers came from a newer version of the app. Update this Mac to receive them.',
  E_EDITION_COVER_HASH: 'A shared cover image did not arrive intact. It will be fetched again.',
  E_EDITION_COVERS: 'Some cover images could not be shared. The numbers are not affected.',
  E_EDITION_FILE: 'A shared file could not be read. It will be fetched again.',
  E_EDITION_FK: 'The shared numbers did not fit together with this Mac\'s data, so they were not used.',
  E_EDITION_FORMAT: 'The shared numbers are in a layout this version of the app cannot read. Update the app.',
  E_EDITION_FORMAT_DOWNGRADE: 'The shared numbers came from an older version of the app, so they were not used.',
  E_EDITION_HASH: 'The shared numbers did not arrive intact, so they were not used. They will be fetched again.',
  E_EDITION_HASH_INVALID: 'The shared numbers did not arrive intact, so they were not used.',
  E_EDITION_HEAD_MISMATCH: 'The team\'s copy changed while this Mac was sending. It will try again.',
  E_EDITION_HEAD_NEWER: 'The team already has newer numbers than this Mac. This Mac will take those first.',
  E_EDITION_HELD: 'This Mac is holding its own numbers until you choose what to keep.',
  E_EDITION_LOCAL_TABLE: 'The shared numbers tried to change something that belongs only to this Mac, so they were not used.',
  E_EDITION_MANIFEST_INVALID: 'The shared numbers came without a readable label, so they were not used.',
  E_EDITION_NO_HEAD: 'The team has not shared any numbers for this yet.',
  E_EDITION_NOT_ENTITLED: 'This Mac is not allowed to share these numbers. Ask the team owner.',
  E_EDITION_OBJECT_REUSED: 'A shared file was sent twice. The second copy was ignored.',
  E_EDITION_ORG_PENDING: 'The team\'s artist list has not arrived yet. Sharing waits for it.',
  E_EDITION_PARTITION_INVALID: 'The shared numbers named an artist in a way this Mac does not recognize.',
  E_EDITION_PARTITION_MISMATCH: 'The shared numbers were for a different artist than expected, so they were not used.',
  E_EDITION_PATH_INVALID: 'A shared file had an unexpected name, so it was not used.',
  E_EDITION_PRUNE: 'Old shared files could not be tidied up. Nothing else is affected.',
  E_EDITION_PUBLISH: 'This Mac could not send its numbers to the team. It will try again.',
  E_EDITION_ROWS: 'The shared numbers did not add up, so they were not used.',
  E_EDITION_RULE: 'Sharing hit an internal rule it could not follow. Nothing was changed.',
  E_EDITION_SELF_HEAD: 'These numbers came from this Mac, so there was nothing to take in.',
  E_EDITION_SEQ_CONFLICT: 'Another Mac sent numbers at the same moment. This Mac will try again.',
  E_EDITION_SEQ_STALE: 'These numbers are older than what this Mac already has, so they were skipped.',
  E_EDITION_SETTINGS: 'The team\'s display settings could not be read. Your own settings were kept.',
  E_EDITION_SIDECAR: 'Some extra team details could not be read. The numbers are not affected.',
  E_EDITION_SIGNATURE: 'The shared numbers were not signed by a Mac on your team, so they were not used.',
  E_EDITION_SIGNING_KEY: 'This Mac has no key to sign what it shares. Sign in to the team again.',
  E_EDITION_SOURCE: 'This Mac\'s own data could not be opened for sharing.',
  E_EDITION_STALE: 'These numbers are out of date, so they were skipped.',
  E_EDITION_STOPPED: 'Sharing was stopped before it finished. It will pick up next time.',
  E_EDITION_TABLES: 'The shared numbers were missing some parts, so they were not used.',
  E_EDITION_TOO_LARGE: 'This artist\'s numbers are too large to share in one go.',
  E_EDITION_WRITER_INACTIVE: 'The Mac that collects for the team is not active right now.',
  // ---- safety net (release 18) ----------------------------------------------
  // One mapping everywhere: E_EDITION_SHRINK and E_EDITION_VERIFY describe
  // RECEIVING (the team's update), E_EDITION_SHRINK_LOCAL describes SHARING
  // (this Mac is about to share less: edition-publisher SHRINK_CODE).
  E_EDITION_VERIFY: 'The team\'s update for this artist didn\'t check out after saving, so it wasn\'t kept.',
  E_EDITION_SHRINK: 'The team\'s update would have removed a lot from this Mac, so it was not used yet. Review it first.',
  E_EDITION_SHRINK_LOCAL: 'This Mac\'s numbers got much smaller since the last share, so they were held back. Review them before sharing.',
  E_EDITION_DECLINED: 'This Mac set aside the team\'s latest numbers. You can still choose to use them.',
  E_SNAPSHOT_SKIPPED: 'A safety copy was not made this time. Your data is unchanged.',
  // ---- team health report and counts check (server, migration 0015) ---------
  E_HEALTH_BAD_ARGUMENT: 'This Mac sent a health report the team server could not read. It will try again later.',
  E_HEALTH_NOT_PERMITTED: 'The team server did not accept this Mac\'s health report. Sign in to the team again.',
  E_HEALTH_THROTTLED: 'The team check ran recently, so it was skipped for now. It will run again soon.',
  E_XCHECK_BAD_ARGUMENT: 'This Mac\'s count check could not be read by the team server. It will try again later.',
  E_XCHECK_NOT_PERMITTED: 'The team server did not accept this Mac\'s count check. Sign in to the team again.',
  E_XCHECK_TOO_MANY: 'This Mac has too many artists to compare in one go. Nothing was changed.',
  E_XCHECK_THROTTLED: 'The counts were compared with the team recently. They will be compared again later.',
  E_FLAGS_BAD_ARGUMENT: 'That team safety setting has a value the team server does not accept.',
  E_FLAGS_UNKNOWN_KEY: 'That team safety setting is not one the team server knows.',
  E_FLAGS_NOT_PERMITTED: 'Only members of the team can read its safety settings.',
  E_FLAGS_NOT_ADMIN: 'Only the team owner or an admin can change the team\'s safety settings.',
  // ---- diagnostics (Help: send diagnostics) -----------------------------------
  E_DIAG_BAD_ARGUMENT: 'The diagnostics could not be sent in a form the team server accepts. The file on your Desktop is fine.',
  E_DIAG_NOT_PERMITTED: 'The team server did not accept diagnostics from this Mac. The file is still on your Desktop.',
  E_DIAG_NOT_ALLOWED: 'Sending diagnostics is turned off for this team. The file is still on your Desktop.',
  E_DIAG_TOO_LARGE: 'The diagnostics were too large to send. The file is still on your Desktop.',
  E_DIAG_NOT_ADMIN: 'Only the team owner or an admin can read diagnostics sent by the team.',
  E_DIAG_NOT_FOUND: 'Those diagnostics are no longer stored by the team.',
  E_DIAG_NOT_SIGNED_IN: 'This Mac is not signed in to a team, so the diagnostics were only saved on your Desktop.',
  E_DIAG_COLLECT: 'The diagnostics to send could not be gathered. The file on your Desktop is fine.',
  E_DIAG_UPLOAD: 'The diagnostics could not be sent. You can share the file on your Desktop yourself.',
  E_DIAG_LEAK_BLOCKED: 'Something private was found in the diagnostics, so nothing was sent.',
  // ---- identity: signing in and finding the team -----------------------------
  E_IDENTITY_CAPTURE_DISAGREES_WITH_STORED: 'The sign-in details on this Mac do not match what was saved before. Sign in again.',
  E_IDENTITY_CAPTURE_UNPARSEABLE: 'The sign-in details could not be read. Sign in again.',
  E_IDENTITY_CAPTURE_WITHOUT_PROVENANCE: 'The sign-in details came from an unknown place, so they were not used.',
  E_IDENTITY_CLOUD_REFUSED: 'The team server turned down this Mac\'s sign-in. Ask the team owner.',
  E_IDENTITY_CLOUD_UNREACHABLE: 'The team server could not be reached. Check the internet connection.',
  E_IDENTITY_CONFIG_REFUSED: 'The team server settings on this Mac are not accepted.',
  E_IDENTITY_DEVICE_UNRESOLVED: 'The team does not recognize this Mac yet. Sign in to the team again.',
  E_IDENTITY_EMAIL_UNCONFIRMED: 'Confirm your email address first, then try again.',
  E_IDENTITY_ENCRYPTION_UNAVAILABLE: 'This Mac cannot store sign-in details safely right now.',
  E_IDENTITY_FAILED: 'Signing in to the team did not work. Try again.',
  E_IDENTITY_INVALID_REQUEST: 'The sign-in request was not accepted. Try again.',
  E_IDENTITY_NO_MEMBERSHIP: 'This account is not part of a team yet. Ask the team owner for an invitation.',
  E_IDENTITY_NO_SESSION: 'This Mac is not signed in to the team.',
  E_IDENTITY_NOT_VERIFIED: 'This account has not been confirmed yet.',
  E_IDENTITY_ORG_UNRESOLVED: 'This Mac could not tell which team it belongs to. Sign in again.',
  E_IDENTITY_STORE_UNAVAILABLE: 'The saved sign-in details could not be opened on this Mac.',
  E_IDENTITY_TOKEN_LEAK: 'A sign-in detail was about to be shown where it should not be, so it was stopped.',
  E_IDENTITY_WRITE_BLOCKED_BY_OPEN_OWNER_GATE: 'The team owner is changing team settings. Try again in a moment.',
  E_IDENTITY_WRITE_WOULD_REKEY_RESOLVABLE_SLOT: 'This Mac already has its place on the team, so it was left as it is.',
  // ---- devices: this Mac's place on the team ---------------------------------
  E_DEVICE_INSTALL_TAKEN: 'Another Mac is already using this place on the team.',
  E_DEVICE_LABEL_REQUIRED: 'Give this Mac a name before joining the team.',
  E_DEVICE_NOT_ACTIVE: 'This Mac is not active on the team right now. Ask the team owner.',
  E_DEVICE_NOT_ENTITLED: 'This Mac is not allowed to do that on the team.',
  E_DEVICE_NOT_FOUND: 'The team does not know this Mac.',
  E_DEVICE_REVOKE_FORBIDDEN: 'Only the team owner can remove a Mac from the team.',
  E_DEVICE_SLOT_UNAVAILABLE: 'The team has no free place for another Mac. Ask the team owner.',
});

// 1.8.5 (verifier D5): the three safety-net checks run in 'warn' or 'enforce'
// mode (shrink-policy, edition-apply verifyModes). WORDS above describe enforce
// (the update was not used / the share was held back). In warn mode nothing was
// stopped: the update WAS used, or the numbers WERE shared, so the sentence says
// that and what to check. The journal records carry the mode (detail.mode).
const WORDS_WARN = Object.freeze({
  E_EDITION_VERIFY: 'The team\'s update for this artist was saved, but a check afterwards did not match. Look it over; the copy saved before it can bring it back.',
  E_EDITION_SHRINK: 'The team\'s update was used, but it removed a lot from this Mac. Check it; the copy saved before it can bring it back.',
  E_EDITION_SHRINK_LOCAL: 'This Mac\'s numbers got much smaller since the last share, and they were shared anyway. Check them before sharing again.',
});

const GENERIC = 'Sharing ran into a problem. It will try again.';

/**
 * The plain-English sentence for a code (the generic one when unknown).
 * opts.mode: 'warn' picks the warn-mode sentence where a code has one (the
 * check let the update or the share go through); anything else, the default.
 */
function wordsFor(code, opts) {
  if (opts && opts.mode === 'warn' && typeof code === 'string' && Object.prototype.hasOwnProperty.call(WORDS_WARN, code)) return WORDS_WARN[code];
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(WORDS, code) ? WORDS[code] : GENERIC;
}

/** True when a code has its own sentence. */
function hasWords(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(WORDS, code);
}

module.exports = { WORDS, WORDS_WARN, GENERIC, wordsFor, hasWords };
