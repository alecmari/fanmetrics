// components/run-row.js — SHARED run-row derivation for the two activity
// surfaces: the global Activity panel (layout/activity-panel.js) and the Data
// screen's Collect section's embedded "Recent activity" feed
// (screens/data/scrapers/view.js + its adapter — S1-U4: was its own
// 'scrapers' route).
//
// The two surfaces keep their OWN wrapper markup/classes (.activity-row vs
// .act-row — full visual consolidation would mean CSS churn for no user win),
// but the DERIVATION that must agree between them lives here:
//   - scrape-type token/label ("posts" / "comments" / "posts + comments")
//   - status → class/label mapping
//   - sweep-vs-platform glyph selection (each surface's classes/sizes kept via
//     the `variant` parameter)
//   - failed-run fix routing: WHERE a failed row should send the user.
//
// U3.5: a failed row sends the user to CONNECTIONS, whatever went wrong —
// that is the screen holding each account's session state, its last result and
// its reconnect affordance. See failedRunRoute() at the foot of this file for
// why the old credential-vs-everything-else split was retired.
//
// `isCredentialError` below still mirrors the backend error taxonomy
// (electron/shared/error-codes.js, which the sandboxed renderer cannot import
// — it's CJS and main-process-owned): codes/phrasings whose fix is
// credential/session-shaped ('relogin' family, plus SPOTIFY_NOT_CONFIGURED).
// It survives because the Collect feed uses it to WORD a row, which is a
// different question from where the row goes.
import { icon } from '../icons.js';
import { platformBrandGlyph } from './platform.js';
import { capFirst } from '../lib/text-case.js';

// Scrape-type token: every activity row says WHAT was scraped, not just which
// account. Comment passes → "comments"; bulk umbrella sweeps → "posts +
// comments" (they spawn both post and comment passes); everything else
// (dashboard/scheduled/history post passes) → "posts".
export function scrapeTypeToken(runType) {
  const t = String(runType || '').toLowerCase();
  if (t === 'comments') return 'comments';
  if (t === 'bulk') return 'posts + comments';
  if (t === 'posts + comments' || t === 'posts+comments') return 'posts + comments';
  return 'posts';
}

// Scrape type capitalized for a meta line ("comments" → "Comments").
export function scrapeTypeLabel(runType) {
  const t = scrapeTypeToken(runType);
  return capFirst(t);
}

export function runStatusClass(status) {
  switch (status) {
    case 'running': return 'running';
    case 'success': return 'done';
    case 'failed': return 'failed';
    case 'cancelled': return 'cancelled';
    default: return '';
  }
}

export function runStatusLabel(status) {
  switch (status) {
    case 'running': return 'Running';
    case 'success': return 'Succeeded';
    case 'failed': return 'Failed';
    case 'cancelled': return 'Cancelled';
    default: return status || 'Unknown';
  }
}

// Sweep-vs-platform glyph. The DECISION (no platform → neutral grid mark; a
// platform → its brand glyph) is shared; each surface keeps its own classes
// and sizes via `variant`:
//   'panel' — Activity panel rows (.activity-glyph)
//   'feed'  — Scrapers screen embedded feed rows (.act-grid / .act-pglyph)
const GLYPH_VARIANTS = {
  panel: {
    sweep: (i) => `<span class="activity-glyph sweep" aria-hidden="true">${i}</span>`,
    sweepSize: 15,
    platform: (g) => `<span class="activity-glyph" aria-hidden="true">${g}</span>`,
    platformSize: 22,
  },
  feed: {
    sweep: (i) => `<span class="act-grid">${i}</span>`,
    sweepSize: 17,
    platform: (g) => `<span class="act-pglyph">${g}</span>`,
    platformSize: 32,
  },
};

export function runRowGlyph(platform, variant = 'panel') {
  const v = GLYPH_VARIANTS[variant] || GLYPH_VARIANTS.panel;
  if (!platform) return v.sweep(icon('grid', { size: v.sweepSize }));
  return v.platform(platformBrandGlyph(platform, v.platformSize));
}

// ── Credential/session-shaped failure detection ──────────────────────────────
//
// Mirrors the `relogin`/`connections` fix families in
// electron/shared/error-codes.js classifyError():
//   - explicit *_AUTH_REQUIRED codes + E_SESSION_MISSING, TIKTOK_AUTH_OR_SIGNING,
//     TIKTOK_CAPTCHA_REQUIRED, E_LOGIN_WINDOW_* (fix: 'relogin')
//   - SPOTIFY_NOT_CONFIGURED (fix: 'connections' — client credentials live there)
//   - the free-text re-login phrasings the scrapers emit ("logged out",
//     "session expired", "needs a re-login", CAPTCHA challenges)
const CRED_CODE_RE = /_AUTH_REQUIRED|E_SESSION_MISSING|TIKTOK_AUTH_OR_SIGNING|TIKTOK_CAPTCHA_REQUIRED|E_LOGIN_WINDOW_(?:TIMEOUT|CANCELLED)|SPOTIFY_NOT_CONFIGURED/;
const CRED_PHRASE_RE = /\bauth(?:entication)?\s*required\b|\bsession (?:may have )?expir(?:ed|y)\b|logged.?out|signed.?out|re.?login|\breconnect(?:ing)?\b|log.?in (?:required|again)|login (?:required|expired)|\bcaptcha\b/i;

export function isCredentialError(raw) {
  if (raw == null) return false;
  const text = String(raw);
  return CRED_CODE_RE.test(text) || CRED_PHRASE_RE.test(text);
}

// Where a FAILED run row should send the user.
//
// ── U3.5 · BOTH BRANCHES NOW LAND ON CONNECTIONS, AND THE SHAPE IS A ROUTE ──
// The previous return was `{ section, title }` — a Settings SUB-SECTION id,
// handed to callers that emitted `data-route="settings" data-section="…"`.
// Two things were wrong with it and they compounded:
//
//   1. Neither destination existed as a Settings section any more. Connections
//      was promoted to a first-class ROUTE, and Health retired outright. The
//      `'health'` branch was inert by the director's own note — the pre-select
//      dropped an unknown id — so a non-credential failure had always landed
//      on whatever Settings section happened to be default, with a tooltip
//      that named a screen the product had deleted.
//   2. Splitting the two branches bought nothing. Connections is where a
//      failed collection run is diagnosed AND repaired: it carries the session
//      state, the last-run result and the reconnect affordance for every
//      account. There is no second surface to send the other half to.
//
// So both branches return the same route-shaped target. `route` (not
// `section`) is the field name, because that is what it now is, and a caller
// still emitting a `data-section` from it would be a caller that had not been
// migrated. `isCredentialError` above is unchanged and still exported — the
// Collect feed uses it to WORD the row, which is a separate question from
// where the row goes.
export function failedRunRoute(_errorMessage) {
  return { route: 'connections', title: 'Open Connections' };
}
