// adapters/attribution-adapter.js — shared Attribution v1 renderer glue.
//
// ATTRIBUTION-SPEC.md §5. One home for the bits every surface (Posts list,
// Post detail, Release detail) needs so nothing is duplicated per-screen:
//   - loadReleaseOptionsForPicker(accountId) — the release list for the manual
//     "Tag this post → pick release" picker (§1.4/§5.1), shaped as
//     [{ value, label }] for components/controls.js's select().
//   - renderPromoPill(promo) — the small chip HTML string (§5.1): solid pill
//     for exact/manual matches, outlined for a fuzzy-accepted match (v1.1;
//     schema-reserved today, so this branch is dormant but correct). Escaped.
//   - renderTagPicker(postId, releaseOptions, { size }) — the always-available
//     manual tag affordance: a select() with a "Tag to release…" placeholder
//     that fires 'attribution-tag-post' on change (handlers.js in each screen
//     registers the actual IPC call + toast + rerender; this module only
//     builds the markup, per "views stay dumb; shaping in adapters").
//
// Views import renderPromoPill/renderTagPicker directly (they are pure HTML-
// string builders, not data-shaping, so living here — not in a view — is only
// to avoid triplicating the same markup across three screens).
import { escapeHtml } from '../lib.js';
import { fmtPct } from '../lib/passport-format.js';
import { select } from '../components/controls.js';

// Cache the release list for a short window so opening a picker on several
// rows (Posts list) doesn't re-fetch per row. Keyed by accountId; invalidated
// whenever the account changes (a stale cache for a switched-away artist is
// simply never read again since the key changes).
let _cache = { accountId: null, options: null };

/**
 * loadReleaseOptionsForPicker(accountId) → Promise<[{ value, label }]>
 * Release list for the manual tag picker, sourced from the existing
 * discography read model (no new IPC — window.api.v2.discography.load already
 * returns { releases: [{ id, title, ... }] }). Honest empty array on any
 * error/missing API — the picker then renders with only its placeholder.
 */
export async function loadReleaseOptionsForPicker(accountId) {
  if (!accountId) return [];
  if (_cache.accountId === accountId && Array.isArray(_cache.options)) return _cache.options;
  if (!window.api?.v2?.discography?.load) return [];
  let res;
  try { res = await window.api.v2.discography.load(accountId); }
  catch (_) { return []; }
  const releases = (res && Array.isArray(res.releases)) ? res.releases : [];
  const options = releases
    .filter((r) => r && r.id && r.title)
    .map((r) => ({ value: r.id, label: r.title }));
  _cache = { accountId, options };
  return options;
}

// Invalidate the release-options cache (call after a release is created/
// deleted so a stale list doesn't linger for the rest of the session).
export function invalidateReleaseOptionsCache() {
  _cache = { accountId: null, options: null };
}

/**
 * renderPromoPill(promo) → HTML string, or '' when promo is null/absent.
 * promo: { releaseId, releaseTitle, matchType } (from getPromoPillsForPosts /
 * getLinkedPostsForRelease). Solid pill for 'exact'/'manual'; outlined pill
 * for 'fuzzy' (v1.1 — schema-reserved, dormant until the review-chip ships).
 * Title attr gives the honest provenance on hover per §5.1.
 */
export function renderPromoPill(promo) {
  if (!promo || !promo.releaseTitle) return '';
  const isFuzzy = promo.matchType === 'fuzzy';
  const tooltip = promo.matchType === 'manual'
    ? 'Tagged manually'
    : (isFuzzy ? 'Auto-suggested, you confirmed' : 'Auto-linked from your campaign marker');
  const cls = isFuzzy ? 'promo-pill promo-pill-outline' : 'promo-pill promo-pill-solid';
  return `<span class="${cls}" title="${escapeHtml(tooltip)}">↳ ${escapeHtml(promo.releaseTitle)}</span>`;
}

// ── Release-detail: Promo Timeline + attribution section (§5.2/§5.3) ────────

// Format a linked-post row for the attribution section's list (§5.3): a
// short caption snippet + a human date + the pill markup. All strings escaped
// by the caller (view.js) since this only trims/formats, never renders HTML.
function _snippet(caption, max = 90) {
  const s = String(caption || '').trim();
  if (!s) return '(no caption)';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * loadPromoTimelineVM(accountId, releaseId, { windowStart, windowEnd }) →
 *   { gatePassed, postCount, captureCount, minPosts, minCaptures, pctDelta,
 *     readoutSentence, overlay: [{xFrac,label,postId,caption}], linkedPosts:
 *     [{ id, postId, snippet, dateLabel, promo }] } | null
 *
 * Composes the release-detail Promo Timeline + attribution section from the
 * attribution IPC channels. Honest gate: gatePassed=false → overlay/readout
 * fields are empty/null so the view renders the "not enough data yet" copy
 * (D12, ATTRIBUTION-SPEC §4.1) instead of a chart overlay. The readout
 * sentence ALWAYS carries "correlation, not causation" per §4.3 — never a raw
 * number alone. Returns null on a missing account/release/API (view omits the
 * whole section).
 */
export async function loadPromoTimelineVM(accountId, releaseId, { windowStart, windowEnd } = {}) {
  if (!accountId || !releaseId) return null;
  if (!window.api?.v2?.attribution) return null;

  let readout;
  try {
    readout = await window.api.v2.attribution.readout(accountId, releaseId);
  } catch (_) {
    return null;
  }
  if (!readout || readout.error) return null;

  const gatePassed = !!readout.gatePassed;

  let overlay = [];
  let linkedPosts = [];
  if (gatePassed) {
    if (windowStart && windowEnd) {
      try {
        const res = await window.api.v2.attribution.overlay(accountId, releaseId, { windowStart, windowEnd });
        overlay = (res && Array.isArray(res.overlay)) ? res.overlay : [];
      } catch (_) { overlay = []; }
    }
    try {
      const linkedRes = await window.api.v2.attribution.linkedPosts(accountId, releaseId);
      const links = (linkedRes && Array.isArray(linkedRes.links)) ? linkedRes.links : [];
      linkedPosts = links.map((l) => ({
        id: l.id,
        postId: l.postId,
        snippet: _snippet(l.caption),
        dateLabel: l.publishedAt ? shortReleaseDate(l.publishedAt) : null,
        publishedAt: l.publishedAt || null, // chart post markers (U15)
        promo: { releaseTitle: null, matchType: l.matchType }, // pill needs no release title on its own page
      }));
    } catch (_) { linkedPosts = []; }
  }

  // §4.3 honest readout sentence — "correlation, not causation" ALWAYS present
  // when a percentage is shown; when pctDelta is null (gate passed but the lift
  // itself isn't computable — e.g. <2 in-window capture points per platform) the
  // section still shows the linked-post list, just without a lift sentence.
  let readoutSentence = null;
  if (gatePassed && readout.pctDelta != null) {
    const dir = readout.pctDelta >= 0 ? 'higher' : 'lower';
    const pct = fmtPct(Math.abs(readout.pctDelta));
    readoutSentence = `In the 30 days after these posts, streams were ${pct} ${dir} than the 30 days before. This is correlation, not causation — other factors move streams too.`;
  }

  return {
    gatePassed,
    postCount: readout.postCount || 0,
    captureCount: readout.captureCount || 0,
    minPosts: readout.minPosts,
    minCaptures: readout.minCaptures,
    pctDelta: readout.pctDelta,
    readoutSentence,
    overlay,
    linkedPosts,
  };
}

// Tiny local date formatter (avoids importing lib.js's formatDateLabel just for
// this one short-form need; matches the "Mon D" idiom used elsewhere for chips).
function shortReleaseDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/**
 * renderTagPicker(postId, releaseOptions, { size }) → HTML string.
 * Always-available manual "Tag to release" control (§1.4 — independent of
 * whether a marker/pill exists). A native select() with a disabled-feeling
 * placeholder value ('') so choosing an option is always a real change event;
 * the screen's handler registers 'attribution-tag-post' and reads
 * data-post-id off the hidden <select> to call window.api.v2.attribution.link.
 * Renders '' (nothing) when there are no releases to tag to yet.
 */
export function renderTagPicker(postId, releaseOptions, { size = 'sm' } = {}) {
  const opts = Array.isArray(releaseOptions) ? releaseOptions : [];
  if (!opts.length) return '';
  return select(
    'attribution-tag-post',
    [{ value: '', label: 'Tag to release…' }, ...opts],
    '',
    {
      ariaLabel: 'Tag this post to a release',
      size,
      dataAttrs: { 'post-id': String(postId) },
    },
  );
}
