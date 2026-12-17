'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// electron/capture/contract.js — payload envelope constants for the in-app
// Capture Window (release 3.6).
//
// This is a CommonJS port of the envelope pieces of extension/shared/contract.js.
// The extension files are ESM (`export const …`) and stay untouched as the
// fallback collection path; electron main is CJS, so the shape constants are
// COPIED here rather than imported. The shapes must stay byte-compatible with
// what electron/sync-import/index.js accepts (see tests/sync-import.test.js):
// the capture path feeds the very same ingest as the extension.
//
// Provenance: payloads built by the capture shapers are tagged
// `source_origin: 'passive'` (the extension tags nothing — its provenance is
// the sync-server transport). The tag flows into the stream_imports ledger.
// ─────────────────────────────────────────────────────────────────────────────

/** Bump when the payload shape changes in a breaking way. */
const SCHEMA_VERSION = 1;

const PAYLOAD_KIND = Object.freeze({
  STREAMING: 'streaming',
  PITCHING:  'pitching',
});

const PITCH_STATUS = Object.freeze({
  PENDING:  'pending',
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
});

const SOURCE_ORIGIN_PASSIVE = 'passive';

/**
 * Registry of the 7 capture platforms. Mirrors extension/shared/contract.js
 * PLATFORMS (startUrl values were live-verified 2026-06 in the extension).
 *
 * ⚠️  Amazon's LIVE artist dashboard is artists.amazon.com — NOT amazonmusic.com.
 * ⚠️  Pitching platforms are READ-ONLY: the capture window NEVER clicks,
 *     submits, or spends credits/Grooviz on them. DOM reads only.
 */
const PLATFORMS = Object.freeze({
  spotify: Object.freeze({
    key: 'spotify', label: 'Spotify for Artists', code: 'SP', kind: 'streaming',
    host: 'artists.spotify.com', readOnly: false,
    startUrl: 'https://artists.spotify.com/',
  }),
  apple: Object.freeze({
    key: 'apple', label: 'Apple Music for Artists', code: 'AM', kind: 'streaming',
    host: 'artists.apple.com', readOnly: false,
    // /ui/ is the React SPA shell — the bare root is a marketing landing page.
    startUrl: 'https://artists.apple.com/ui/',
  }),
  amazon: Object.freeze({
    key: 'amazon', label: 'Amazon Music for Artists', code: 'AZ', kind: 'streaming',
    host: 'artists.amazon.com', readOnly: false,
    startUrl: 'https://artists.amazon.com/reports/overview',
  }),
  pandora: Object.freeze({
    key: 'pandora', label: 'Pandora AMP', code: 'PD', kind: 'streaming',
    host: 'amp.pandora.com', readOnly: false,
    // /artist-dashboard redirects to /creator/<AR:id>/home.
    startUrl: 'https://amp.pandora.com/artist-dashboard',
  }),
  groover: Object.freeze({
    key: 'groover', label: 'Groover', code: 'GR', kind: 'pitching',
    host: 'groover.co', readOnly: true,
    startUrl: 'https://groover.co/en/band/dashboard/',
  }),
  submithub: Object.freeze({
    key: 'submithub', label: 'SubmitHub', code: 'SH', kind: 'pitching',
    host: 'submithub.com', readOnly: true,
    startUrl: 'https://www.submithub.com/submissions',
  }),
  dailyplaylists: Object.freeze({
    key: 'dailyplaylists', label: 'Daily Playlists', code: 'DP', kind: 'pitching',
    host: 'dailyplaylists.com', readOnly: true,
    startUrl: 'https://dailyplaylists.com/dashboard/',
  }),
});

const PLATFORM_KEYS = Object.freeze(Object.keys(PLATFORMS));

function isCapturePlatform(key) {
  return Object.prototype.hasOwnProperty.call(PLATFORMS, String(key || '').toLowerCase());
}

// ── Factory helpers (verbatim semantics from extension/shared/contract.js) ───

function _defaultAccount() {
  return {
    followers:              null,
    monthlyListeners:       null,
    monthlyActiveListeners: null,
    newActiveListeners:     null,
    superListeners:         null,
    streams:                null,
    saves:                  null,
    playlistAdds:           null,
    streamsPerListener:     null,
  };
}

function _defaultGeo()     { return { countries: [], cities: [] }; }
function _defaultSources() { return { playlists: [], streamSources: [] }; }
function _today()          { return new Date().toISOString().slice(0, 10); }
function _merge(base, partial) { return Object.assign({}, base, partial); }

/**
 * Create a fully-shaped StreamingPayload, shallow-deep-merging the partial
 * exactly like the extension factory does. `demographics` is OMITTED (never
 * null) when the platform does not provide it.
 */
function createStreamingPayload(partial = {}) {
  const base = {
    kind:       PAYLOAD_KIND.STREAMING,
    platform:   null,
    artistRef:  { id: null, url: null, name: null },
    capturedAt: _today(),
    period:     { start: null, end: null, label: null },
    account:    _defaultAccount(),
    geo:        _defaultGeo(),
    releases:   [],
    sources:    _defaultSources(),
    signals:    {},
  };

  const result = _merge(base, partial);

  if (partial.account)   result.account   = _merge(_defaultAccount(), partial.account);
  if (partial.geo)       result.geo       = _merge(_defaultGeo(), partial.geo);
  if (partial.sources)   result.sources   = _merge(_defaultSources(), partial.sources);
  if (partial.artistRef) result.artistRef = _merge({ id: null, url: null, name: null }, partial.artistRef);
  if (partial.period)    result.period    = _merge({ start: null, end: null, label: null }, partial.period);

  result.kind = PAYLOAD_KIND.STREAMING;
  if (!partial.capturedAt) result.capturedAt = _today();
  return result;
}

/**
 * Create a fully-shaped PitchingPayload.
 * ⚠️  READ-ONLY collectors only — `submissions` is history the user already
 * sent via the platform's own UI.
 */
function createPitchingPayload(partial = {}) {
  const base = {
    kind:        PAYLOAD_KIND.PITCHING,
    platform:    null,
    artistRef:   { id: null, url: null, name: null },
    capturedAt:  _today(),
    submissions: [],
  };
  const result = _merge(base, partial);
  if (partial.artistRef) result.artistRef = _merge({ id: null, url: null, name: null }, partial.artistRef);
  result.kind = PAYLOAD_KIND.PITCHING;
  if (!partial.capturedAt) result.capturedAt = _today();
  return result;
}

/**
 * Normalize a raw platform status string to a canonical PITCH_STATUS value.
 * Verbatim semantics from extension/shared/contract.js normalizePitchStatus.
 */
function normalizePitchStatus(platformKey, rawStatus) {
  const s = (rawStatus || '').trim().toLowerCase();

  switch (platformKey) {
    case 'dailyplaylists': {
      if (s === 'declined') return PITCH_STATUS.REJECTED;
      if (s === 'accepted' || s === 'approved') return PITCH_STATUS.ACCEPTED;
      return PITCH_STATUS.PENDING;
    }
    case 'groover': {
      if (s === 'share' || s === 'shared') return PITCH_STATUS.ACCEPTED;
      if (s === 'feedback') return PITCH_STATUS.REJECTED;
      if (s === 'expired') return PITCH_STATUS.REJECTED;
      return PITCH_STATUS.PENDING;
    }
    case 'submithub': {
      if (s === 'accepted' || s === 'approved') return PITCH_STATUS.ACCEPTED;
      if (s === 'declined' || s === 'rejected') return PITCH_STATUS.REJECTED;
      return PITCH_STATUS.PENDING;
    }
    default: {
      if (s === 'accepted' || s === 'approved' || s === 'share' || s === 'shared') {
        return PITCH_STATUS.ACCEPTED;
      }
      if (s === 'declined' || s === 'rejected' || s === 'feedback' || s === 'expired') {
        return PITCH_STATUS.REJECTED;
      }
      return PITCH_STATUS.PENDING;
    }
  }
}

module.exports = {
  SCHEMA_VERSION,
  PAYLOAD_KIND,
  PITCH_STATUS,
  SOURCE_ORIGIN_PASSIVE,
  PLATFORMS,
  PLATFORM_KEYS,
  isCapturePlatform,
  createStreamingPayload,
  createPitchingPayload,
  normalizePitchStatus,
};
