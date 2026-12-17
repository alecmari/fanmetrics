// screens/settings/sections/api-connections.js — §13 · API CONNECTIONS
// (rail id 'api', 2026-09-01).
//
// ── THIS SECTION IS NOT A PORT, AND IT IS NOT A SECOND IMPLEMENTATION ──────
// The Official API credential surface — one card per platform (Instagram,
// Facebook, TikTok, YouTube, Twitch, SoundCloud, Spotify, Bluesky, X) with its
// auth panel (Meta token paste + OAuth, TikTok Login Kit OAuth, client
// credentials, keyless) and the App Services rows (Twitch, Apify, creative
// analysis, Google Sheets) — is `screens/connections/view.js`'s
// `renderConnectionsView`, driven by `adapters/connections-adapter.js` →
// `window.api.connections.list`. It has been complete and tested since
// WU-B11 / P4-2 / OE-U1.
//
// It was the LEGACY five-section Settings body's 'connections' sub-section.
// U-90 promoted the capture BOARD (lanes · attention · procedures) to the
// first-class 'connections' route and retired that sub-section; U-73's rail
// flip then made the legacy body unreachable. The board never absorbed these
// cards, so from that day the only place a TikTok or Meta OAuth connection
// could be STARTED had no door — the same class of orphaning SD-U73-3 recorded
// for Personas, and closed the same way: a rail-table edit plus a delegating
// wrapper, not a rebuild.
//
// The rail id is `api`, NOT `connections`: `connections` is a route now, and
// tests/settings-u35-truth.test.js pins `isSettingsSection('connections') ===
// false` on purpose. This is the credential surface, not the board.
//
// ── DATA SOURCES (every displayed value, named) ────────────────────────────
//   platform cards + state      window.api.connections.list, via
//                               adapters/connections-adapter.js → loadConnectionsVM
//   capture cross-link notes    window.api.v2.sync.load (same adapter)
//   Meta token lifecycle        window.api.activity.load (same adapter)
//   App Services rows           ctx.settings (the settings bundle the route
//                               loader already fetched) + window.api.sheets.loadConfig
//
// The section's own `load(state)` writes the VM to BOTH `state.connections`
// (the key the legacy handlers in screens/connections/handlers.js read and
// write — they are registered by screens/settings/handlers.js and drive this
// surface's every button) and the chassis VM this registry hands to
// `render(vm, ctx)`. Same object, written once.

import { renderConnectionsView } from '../../connections/view.js';
import { unreadRow, readSettings } from '../row.js';
import { load as loadConnections } from '../../connections/handlers.js';

/**
 * render(vm, ctx) — the section body.
 *
 * `vm` is the chassis spine, extended by this section's own `load()` with
 * `connections`. An absent `vm.connections` is handed through as-is: the
 * delegated view draws its own typed-absent state ("the platform catalogue did
 * not answer") rather than a fabricated empty list — that distinction is the
 * view's own W6-FIX B-7 and this wrapper must not erase it.
 */
export function renderApiConnectionsSection(vm, ctx) {
  const c = ctx || {};
  const connectionsVM = (vm && vm.connections && typeof vm.connections === 'object')
    ? vm.connections
    : null;

  // §5.9 failed-read rule (w1ai-b 2026-09-25): the key rows (Apify, YouTube
  // Data API, Meta, Twitch) are read from the settings bundle, and a failed
  // read arrives as `{}` — which would draw every key as "Not set up". Inside
  // Settings those rows are withheld and ONE unread row with Retry stands in.
  const failedRead = !!c.settingsEmbed && !!c.settings && typeof c.settings === 'object'
    && !readSettings(c.settings);
  if (failedRead) {
    return renderConnectionsView(connectionsVM, { ...c, settings: null })
      + unreadRow({
        id: 'ck-keys-unread',
        label: 'Saved keys',
        help: 'The saved keys (Apify, YouTube Data API, Meta, Twitch) didn’t load, so none is shown as set or '
          + 'not set. Retry reads them again.',
      });
  }
  return renderConnectionsView(connectionsVM, c);
}

/**
 * load(state) — the data door.
 *
 * Mirrors the legacy route loader's own 'connections' branch: the connections
 * VM (artist-scoped, DEEP-015-safe inside the delegated loader), then the
 * Google Sheets config the App Services rows read, cached unless the section
 * switch invalidated it. The chassis swallows a throw from here, so a failed
 * read leaves whatever was already on state and the view draws its own
 * typed-absent state.
 */
export async function loadApiConnectionsSection(state) {
  if (!state) return;

  await loadConnections(state);

  if (!state.sheets || typeof state.sheets !== 'object') {
    state.sheets = { config: null, connection: null, lastSync: null };
  }
  const sheetsApi = (typeof window !== 'undefined' && window.api && window.api.sheets) || null;
  if (state.sheets.config == null && sheetsApi && typeof sheetsApi.loadConfig === 'function') {
    state.sheets.config = await sheetsApi.loadConfig().catch(() => null);
    if (state.sheets.config && state.sheets.config.lastSync && state.sheets.lastSync == null) {
      state.sheets.lastSync = state.sheets.config.lastSync;
    }
  }

  state.settingsChassis = {
    ...(state.settingsChassis || {}),
    connections: state.connections,
  };
}
