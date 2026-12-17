// screens/music/catalog-cards.js — Catalog "momentum cards" grid (S5-M1, D4-A).
//
// Ranked, at-a-glance per-release cards: cover, title/type/date, a per-service
// split bar, total streams + weekly delta (toned), and a provenance glyph.
// Ranked by whichever sort is currently active (reuses the discography
// screen's OWN sort select + 'discography-set-sort' action — Music's view
// renders that control ABOVE this grid so both catalogViewMode branches share
// the same sort state/UI). Card click reuses the existing 'open-release'
// action (release-detail/handlers.js) — the SAME data-action the compact
// table rows already dispatch, so the release-detail drill-in behaves
// identically from either view mode.
//
// P4-1 (S5 checkpoint gap closed): the discography read model now emits
// per-release `platformTotals` ([{platformKey,total,capturedAt,provenance}] —
// see discography-read-model.js's `_buildPlatformTotals`), and the adapter
// (adapters/discography-adapter.js) shapes it into `platformShares`
// ([{platformKey,name,hue,total,totalFormatted,pct,capturedAt,provenance}],
// largest-remainder rounded so the segments sum to exactly 100). The split
// bar below renders REAL stream-share segments from `platformShares` when the
// adapter provides them, each one a Lens-inspectable `.chart-hit` carrying its
// own value/provenance/capturedAt. `platformShares` only ever contains
// streaming platform keys (the read model FKs releases to account_id, never
// to a persona — streaming is artist-level, never mixed with social counts;
// see CLAUDE.md), so the same-base-only rule holds by construction, not by a
// runtime filter. When `platformShares` is empty (older cached VM, or a
// release whose points somehow yielded no anchor) the bar falls back to the
// PRESENCE-only rendering — equal-width segments from `sources` — rather than
// inventing a share from a number that doesn't exist.
//
// Pure HTML-string render, no DOM, no data fetching. Every interpolated value
// (release titles, platform keys used only as CSS lookups) is escaped.
import { escapeHtml, resolveArtworkUrl } from '../../lib.js';
import { fmtPct } from '../../lib/passport-format.js';
import { coverSlot } from '../../cover-slots.js';
import { icon } from '../../icons.js';
import { deltaSpan } from '../../components/ui.js';
import { serviceBar, serviceChip, barSegments } from '../../components/service-viz.js';
import { provenanceBadge } from '../../components/provenance-badge.js';
import { normalizeProvenance } from '../../adapters/provenance-map.js';
import { sortReleases, activePlatformFilter, PLATFORM_FILTER_ALL } from './catalog/adapter.js';
import { streamsFacts, factsFor, factsText, breakdownChips } from './catalog/report-model.js';
import { lensHtml, buildProvMapAttr } from '../../components/lens.js';
import { releaseDeepLinkHref } from '../../core/drill-stack.js';
import { pfColorVar, chartRotationVar } from '../../platform-palette.js';
import { datasetDate, toIsoDate } from '../../adapters/_shared/dataset-clock.js';
import { finiteNum } from '../../lib/typed-null.js';

// V5 TASK 3-CATALOG: canonical platform-hue tokens (styles/06-platform-hues.css)
// for the split-bar segments below, replacing the old --chart-N rotation. Only
// platforms with a REAL token are mapped (applemusic folds to apple, the same
// normalization the adapter already applies elsewhere); anything else falls
// back to the existing --chart-N rotation rather than fabricating a token that
// doesn't exist. The key is checked against a fixed allow-list before it is
// ever embedded in the returned string, so an unexpected platformKey can never
// inject anything beyond the safe --chart-N fallback.
//
// U10-08: the token table + alias map was previously duplicated here and in
// ./catalog/view.js and screens/data/scrapers/view.js ("kept independently
// editable" — in practice three copies that could silently disagree, and did:
// none of them aliased `twitter → x`). The LOOKUP is now shared through
// platform-palette.js; the per-surface fallback policy stays local, which is
// the part that genuinely differs between these surfaces.
function _pfColorVar(platformKey, fallbackIndex) {
  return pfColorVar(platformKey, chartRotationVar(fallbackIndex));
}

// Pick the single most-representative provenance for a release's glyph: the
// HIGHEST-RANK source across its contributing platforms (never averages or
// guesses — "most accurate available" mirrors the followers-source pill
// convention). Returns null when the release carries no latestSources at all
// (an honest omission, not a fabricated 'unknown' glyph on every card).
function _representativeProvenance(latestSources) {
  const entries = latestSources && typeof latestSources === 'object' ? Object.values(latestSources) : [];
  if (!entries.length) return null;
  let best = null;
  let bestRank = -1;
  for (const raw of entries) {
    const norm = normalizeProvenance(raw);
    if (norm.rank > bestRank) {
      bestRank = norm.rank;
      best = raw;
    }
  }
  return best;
}

// Presence-only fallback: one equal-width segment per contributing platform,
// platform-brand-colored via the shared hue scheme (same colorAt convention
// stackedBar's own callers use elsewhere on this screen — var(--chart-N)
// rotation — kept LOCAL here rather than pulled through stackedBar() itself
// since stackedBar's aria-label/inline-label machinery is built around a real
// pct claim, which this bar explicitly is not making). Used ONLY when the
// release carries no `platformShares` (see _renderSplitBar below) — never
// fabricates a share from a number that doesn't exist.
function _renderPresenceBar(sources) {
  const list = Array.isArray(sources) ? sources.filter(Boolean) : [];
  if (!list.length) {
    return `<div class="mc-split mc-split-empty" role="img" aria-label="No source data"></div>`;
  }
  const segs = list.map((platformKey, i) => (
    `<span class="mc-split-seg" style="background:${_pfColorVar(platformKey, i)};" title="${escapeHtml(String(platformKey))}"></span>`
  )).join('');
  const label = `Sources: ${list.map((k) => String(k)).join(', ')}`;
  return `<div class="mc-split" role="img" aria-label="${escapeHtml(label)}">${segs}</div>`;
}

// P4-1: real stream-share split bar. Each segment's width is its actual
// `pct` (largest-remainder rounded upstream so the segments sum to exactly
// 100 — see adapters/discography-adapter.js's _buildShareSegments), and the
// WRAPPER carries `data-action="lens-open"` + a per-segment prov-map
// (buildProvMapAttr) — the SAME generic mechanism chart wrappers everywhere
// else use, so clicking/tabbing to a `.chart-hit` segment opens the standard
// Lens with a real Source/Captured row instead of a fabricated one.
//
// Renders INLINE, inside the card's own `<a data-action="open-release">`
// anchor, in the bar's normal flow position (unlike the pin button/provenance
// glyph, which had to move OUTSIDE the anchor as siblings to stay reachable —
// see _pinButton/_provGlyphTarget above). This is safe here specifically
// because event dispatch resolves via `event.target.closest('[data-action]')`
// starting at the actual click point: a click landing inside
// `.mc-split-shares` resolves to THIS wrapper (the nearest `[data-action]`
// ancestor-or-self), never bubbling out to the anchor's own `open-release` —
// the DOM spec's `closest()` always returns the innermost match, regardless
// of how deep it's nested. (The provenance glyph/pin button are laid out as
// small ABSOLUTE corner badges, so a sibling costs them nothing visually;
// this bar needs to occupy its normal flex-row slot between the cover and the
// total/delta footer, which nesting — not a sibling — makes trivial.)
//
// Falls back to the honest presence bar (_renderPresenceBar) when the
// release has no platformShares — never invents a share.
function _renderSplitBar(r, ctx) {
  const shares = Array.isArray(r.platformShares) ? r.platformShares : [];
  if (!shares.length) return _renderPresenceBar(r.sources);

  const seriesName = `release-share:${r.id}`;
  const provEntries = shares.map((s) => ({
    seriesName,
    date: s.platformKey,
    prov: s.provenance,
    capturedAt: s.capturedAt,
  }));
  const provMapAttr = buildProvMapAttr(provEntries);

  const segs = shares.map((s, i) => {
    const label = `${s.name}: ${s.totalFormatted} streams (${fmtPct(s.pct)})`;
    const color = _pfColorVar(s.platformKey, i);
    return `<span class="chart-hit mc-split-seg" data-inspect data-cv="${escapeHtml(s.totalFormatted)}" data-cl="${escapeHtml(s.platformKey)}" data-cs="${escapeHtml(seriesName)}" data-cc="${escapeHtml(color)}" style="width:${s.pct}%;background:${color};flex:0 0 auto;" role="button" tabindex="0" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"></span>`;
  }).join('');

  // No role="img" on this wrapper (unlike the decorative presence bar above):
  // its children are real `role="button"` focus stops each carrying their own
  // accessible name, and `role="img"` on an ancestor would flatten those
  // descendants out of the accessibility tree in some AT implementations —
  // exactly the shape .trend-charts (release/view.js) already uses for its
  // own lens-open chart wrapper (a plain positioning div, no role).
  const ownLens = (ctx && ctx.lens && ctx.lens.seriesName === seriesName) ? lensHtml(ctx) : '';
  return `<div class="mc-split mc-split-shares" data-action="lens-open"${provMapAttr}>${segs}${ownLens}</div>`;
}

// A195, card half. The rail resolves an album/EP parent's cover from its first
// member (adapters/music-adapter.js's `_groupArtwork`) because the synthetic
// group container carries no `artworkUrl` of its own. The card grid renders the
// SAME releases beside that rail, so it takes the SAME rule — otherwise the
// album shows a cover in the rail and "no art" on its card, six inches apart,
// which is the A194 defect in a different costume.
function _groupArtwork(r) {
  const members = Array.isArray(r && r.members) ? r.members : [];
  for (const m of members) {
    if (m && typeof m.artworkUrl === 'string' && m.artworkUrl) return m.artworkUrl;
  }
  return null;
}

// 154-6 A1: a cover SLOT — one root element per branch, so a resolving cover
// repaints this cover instead of the whole app.
function _renderCover(r, mediaCache) {
  const own = r.artworkUrl || (r.isGroup === true ? _groupArtwork(r) : null);
  return coverSlot(own, () => _coverTile(r, own, mediaCache || {}), mediaCache);
}
function _coverTile(r, own, mediaCache) {
  const resolved = resolveArtworkUrl(own, mediaCache);
  if (resolved) {
    return `<span class="mc-cover" aria-hidden="true" style="background-image:url('${escapeHtml(resolved)}');background-size:cover;background-position:center;color:transparent;"></span>`;
  }
  // B205, card half. The rail states the rule for this surface (rail.js's
  // `_art`): `no art` is the TERMINAL never-stored string and must not be
  // painted over a cover that is merely still in flight. The cards answer the
  // identical condition for the identical releases, so they take the identical
  // three states — artwork · a neutral in-flight tile with no text · the typed
  // plate. `mediaCache[url]` is 'pending'/absent while the media:cover proxy is
  // still working, 'error' once that fetch has terminally failed.
  if (own && typeof own === 'string' && !own.startsWith('data:')) {
    const state = (mediaCache || {})[own];
    if (state !== 'error') {
      return '<span class="mc-cover mc-cover--loading" aria-hidden="true" title="Cover image is loading."></span>';
    }
  }
  // A194: ONE missing-artwork treatment on this screen. The rail states the
  // rule for the whole surface (rail.js:12 — "the `no art` placeholder (never
  // a blank square)") and the contract's own emptyRow uses a single treatment;
  // this card used to answer the identical condition, for the identical
  // releases, six inches away, with a filled three-letter monogram tile. A
  // monogram also READS as artwork — it looks designed, so "THE"/"BLU" invite
  // the reader to believe a cover was found. The rail's placeholder says the
  // true thing instead. Same class, same geometry; only the fill changes.
  return `<span class="mc-cover mc-cover--none" aria-hidden="true">no art</span>`;
}

// numbers-17 U3: the headline is the COMBINED streams gained and the combined
// total (read model combinedGain / combinedLifetime), each service over its own
// window; the per-service breakdown is the always-visible chip row. The old
// weekly-% delta is gone with the Spotify-led ranking.
function _factsOf(r, plat) {
  const base = r && r.streams !== undefined ? r.streams : streamsFacts(r);
  return factsFor(base, plat);
}

function _cardAriaLabel(r, plat) {
  const parts = [r.title];
  if (r.meta) parts.push(r.meta);
  // B232: an unmeasured release announces its typed reason, never "0 total
  // streams" — the accessible name states the same fact the card prints.
  if (!_isMeasured(r)) {
    parts.push(_absenceReason(r));
    return parts.join(', ');
  }
  const f = _factsOf(r, plat);
  const t = factsText(f);
  if (t) {
    parts.push(f.gain != null ? (f.scope === 'all' && f.gainLine ? f.gainLine : [t.gainStreams, t.span, t.rate].filter(Boolean).join(' ')) : t.noGain);
    // VISUAL-FIRST-17: the card draws logos and a bar; every word they replace
    // stays in the accessible name (services counted, tracks, who is left out).
    if (f.gain != null) {
      if (f.scope === 'all' && f.gainLine == null) parts.push(t.services);
      if (t.tracks) parts.push(t.tracks);
      if (f.scope === 'all') {
        const chips = breakdownChips(f);
        if (chips.length) parts.push(`by service: ${chips.map((c) => (c.included ? `${c.label} ${c.value} over ${c.span}` : `${c.label} ${c.reason || 'not counted'}`)).join(', ')}`);
      }
    }
    if (t.lifetime != null) parts.push(`${t.lifetime} streams in total${t.lifeServices ? ` ${t.lifeServices}` : ''}${t.lifeThrough ? `, ${t.lifeThrough}` : ''}`);
    return parts.filter(Boolean).join(', ');
  }
  if (r.total) parts.push(`${r.total} total streams`);
  return parts.join(', ');
}

// W-INT-4 (INTERACTION-SPEC.md §2 VERB 3 COMPARE): the pin button lives
// OUTSIDE the card's own <a data-action="open-release"> anchor (a sibling
// inside a non-interactive wrapper div), never nested inside it — nesting an
// interactive pin button inside the anchor would both violate the no-nested-
// interactive-elements a11y rule AND require a fragile event.preventDefault()
// to stop the anchor's own navigation from firing on the same click. The
// wrapper is a plain <div>, so nothing about the existing 'open-release'
// click/keyboard path changes.
function _pinButton(r, pinned) {
  return `<button type="button" class="pin-btn${pinned ? ' pinned' : ''}" data-action="compare-pin" data-pin data-kind="release" data-ref="release:${escapeHtml(r.id)}" data-release-id="${escapeHtml(r.id)}" aria-pressed="${pinned ? 'true' : 'false'}" aria-label="${pinned ? `Unpin ${escapeHtml(r.title)} from compare` : `Pin ${escapeHtml(r.title)} to compare`}" title="${pinned ? 'Unpin from compare' : 'Pin to compare (c)'}">${icon('pin', { size: 13 })}</button>`;
}

// W-INT-6 (INTERACTION-SPEC.md §3 the consistency contract, rule 1: "glyph
// present ⇒ the Lens opens"): this is the ONLY provenanceBadge()/`.prov-
// glyph` site across the 5 shipped screens' render strings (grep-confirmed)
// — every other screen's provenance surfacing uses a DIFFERENT glyph (the
// platform-brand `.pg-chip`, not a `.prov-glyph`), which the contract does
// not cover. The glyph sits INSIDE the card's own `<a data-action="open-
// release">` anchor — the exact same nested-competing-action conflict
// W-INT-2 flagged for Today's mover sparklines (a second data-action inside
// an already-actioned ancestor is unreachable, since the dispatcher resolves
// the SINGLE nearest `[data-action]` ancestor). Fix: render the glyph as its
// OWN small `lens-open` target, a SIBLING of the anchor inside the
// non-interactive `.mc-card-wrap` (the exact wrap-and-sibling pattern the
// pin button already established in this same file for an identical
// reason). Carries the card's own total/title as its Lens payload (data-cv/
// data-cs, the same attrs `readHitDatum` reads off ANY element, not just a
// `.chart-hit` circle) plus a one-entry prov-map so the Lens's Source row
// shows the real, already-computed representative provenance — never a
// fabricated per-point series (this card has no time series, only a single
// current total, so the Lens opens with Date omitted, matching the
// contract's own honest-omission posture for a non-time-anchored datum).
function _provGlyphTarget(r, prov, ctx) {
  if (!prov) return '';
  const seriesName = `release:${r.id}`;
  const provMapAttr = buildProvMapAttr([{ seriesName, date: 'current', prov, capturedAt: null }]);
  const badge = provenanceBadge(prov, { size: 'sm' });
  const ownLens = (ctx && ctx.lens && ctx.lens.seriesName === seriesName) ? lensHtml(ctx) : '';
  // a11y: role="button" + tabindex="0" (a real, single, always-active focus
  // stop — no roving group needed, this is exactly ONE target per card, not
  // a dense series) + an accessible name (axe aria-command-name — a
  // role="button" MUST have one; mirrors chart-core.js's hitTarget() own
  // "Inspect X: Y" phrasing for the identical reason, caught by the same
  // live smoke pass).
  const ariaLabel = escapeHtml(`Inspect source for ${r.title}`);
  return `<span class="mc-prov-target" data-action="lens-open" data-inspect data-cv="${escapeHtml(r.total || '')}" data-cl="current" data-cs="${escapeHtml(seriesName)}"${provMapAttr} role="button" tabindex="0" aria-label="${ariaLabel}">${badge}${ownLens}</span>`;
}

// ── POLISH ITER-1 · L06 / B232 — one release, one typing ────────────────────
//
// MEASURED DEFECT: "Blue Skies" (a future-dated release with nothing captured)
// rendered "— unreleased — 11/13" in the rail and, six inches away in the card
// grid, the figure "0" in JetBrains 17/700 plus a share bar with a 3px sliver.
// "0" is a MEASURED-ZERO rendering of a never-captured entity — DESIGN-STANDARD
// §10 (typed absence, never a fabricated value) and §7 (one grammar per
// surface). The card now says exactly what the rail says.
//
// The classifier is the rail's own, restated (adapters/music-adapter.js's
// `_isLive` / `_emptyReason`, which are module-private there): a release is
// MEASURED when its own series carries more than one finite point — one point
// is a first capture, not a trend — and the typed reason is "unreleased — MM/DD"
// only when there is a real dataset date to call the release date future
// against, otherwise "no import yet". Guessing either would be the fabrication
// L2 forbids. tests/catalog-card-typed-absence.test.js pins both halves.
function _isMeasured(r) {
  // A190's gate, restated: a release dated AFTER the dataset clock has not
  // happened yet, so nothing about it CAN have been measured. The read model
  // still ships it with a zero-filled series (that is how "Blue Skies" arrived
  // here with `spark` full of zeros and `totalNum: 0`), and that zero-fill is
  // exactly what must not be printed as a figure. The gate is narrow: it fires
  // only when the release is future-dated AND carries nothing measured — a
  // future-dated release that somehow HAS captures keeps every one of them.
  const total = finiteNum(r && r.totalNum);
  const week = finiteNum(r && r.weekAbs);
  const iso = toIsoDate(r && r.releaseDate);
  const today = datasetDate();
  if (iso && today && iso > today && (total === null || total === 0) && (week === null || week === 0)) return false;
  const pts = Array.isArray(r && r.spark) ? r.spark : [];
  const finite = pts.filter((v) => finiteNum(v) !== null).length;
  if (finite > 1) return true;
  // A release with no series but a real captured total is still measured (the
  // read model's single-capture case) — only a release with NOTHING measured
  // falls through to the typed-absence card.
  return total !== null && total > 0;
}

function _absenceReason(r) {
  const today = datasetDate();
  const iso = toIsoDate(r && r.releaseDate);
  if (iso && today && iso > today) return `unreleased — ${iso.slice(5, 10).replace('-', '/')}`;
  return 'no import yet';
}

function _figures(r, plat) {
  const f = _factsOf(r, plat);
  const t = factsText(f);
  if (!t) {
    // An older VM without the combined facts: the release's own total, no gain claimed.
    return `<div class="mc-card-foot"><div class="mc-card-total">${escapeHtml(r.total)}</div><div class="mc-card-delta"><span class="delta-muted">—</span></div></div>`;
  }
  // VISUAL-FIRST-17 (owner 2026-10-12): one hero (the read model's combined gain,
  // with its ≈), one quiet total, and the per-service split as logos + a stacked
  // bar. The sentences this replaces (services counted, window, rate, tracks,
  // through-dates) ride in the hover title and in the card's accessible name.
  // No ⓘ here: the card is a link, and a button may not nest in one.
  const has = f.gain != null;
  const why = has ? '' : t.noGainShort;
  const words = has ? [t.services, t.span, t.rate, t.tracks].filter(Boolean).join(' · ') : t.noGain;
  const gain = has
    ? `${deltaSpan(t.gain, f.gain < 0 ? 'neg' : 'pos')}<span class="vfc-unit">gained</span>`
    : '<span class="delta-muted">—</span>';
  const chips = f.scope === 'all' ? breakdownChips(f) : [];
  // One logo row, never two: the legend lists every service (a left-out one is a
  // dimmed logo with a dash, in line with the rest), and the stacked bar is drawn
  // only when at least two services have a gain to compare. A lone service or a
  // no-gain card gets the legend alone, never a one-colour full-width bar or an
  // empty track.
  const bar = chips.length
    ? `<div class="vfc-by">${barSegments(chips).length > 1
      ? serviceBar(chips, { tip: false, maxLegend: 0, size: 14, label: 'Streams gained by service' })
      : `<span class="sv-legend" role="group" aria-label="Streams gained by service">${chips.map((c) => serviceChip(c, { size: 14 })).join('')}</span>`}</div>`
    : '';
  const life = [t.lifeServices, t.lifeThrough, t.lifeTracks].filter(Boolean).join(' · ');
  const total = t.lifetime != null
    ? `<div class="mc-card-total vfc-total" title="${escapeHtml(life)}">${escapeHtml(t.lifetime)}<span class="gx-total-k"> total</span></div>`
    : '<div class="mc-card-total vfc-total mc-card-total--absent">—</div>';
  return `<div class="mc-card-foot vfc-foot">
          <div class="mc-card-delta vfc-gain" title="${escapeHtml(words)}">${gain}</div>
          ${total}
        </div>
        ${why ? `<div class="vfc-why">${escapeHtml(why)}</div>` : ''}
        ${bar}`;
}

function _renderCard(r, mediaCache, pinned, ctx, plat) {
  const prov = _representativeProvenance(r.latestSources);
  const provHtml = _provGlyphTarget(r, prov, ctx);
  const measured = _isMeasured(r);
  // Nothing measured → no share bar at all (a bar drawn from no shares is a
  // claim about a distribution nobody captured) and no fabricated figure.
  const body = measured
    ? `${_renderSplitBar(r, ctx)}
        ${_figures(r, plat)}`
    : `<div class="mc-card-foot mc-card-foot--absent">
          <div class="mc-card-total mc-card-total--absent">— ${escapeHtml(_absenceReason(r))}</div>
        </div>`;
  return `
    <div class="mc-card-wrap">
      <a class="mc-card" data-action="open-release" data-drill data-drill-mode="descend" data-entity-ref="release:${escapeHtml(r.id)}" data-release-id="${escapeHtml(r.id)}" href="${escapeHtml(releaseDeepLinkHref(r.id))}" aria-label="${escapeHtml(_cardAriaLabel(r, plat))}">
        <div class="mc-card-top">
          ${_renderCover(r, mediaCache)}
          <div class="mc-card-titles">
            <div class="mc-card-title">${escapeHtml(r.title)}</div>
            <div class="mc-card-meta muted sm">${escapeHtml(r.meta || '—')}</div>
          </div>
        </div>
        ${body}
        <div class="mc-card-chev" aria-hidden="true">${icon('chevron-right', { size: 15 })}</div>
      </a>
      ${provHtml}
      ${_pinButton(r, pinned)}
    </div>`;
}

// Renders one card per TOP-LEVEL catalog entity — standalone releases AND
// group (Album/EP) rollups alike, ranked by the active sort. A group rollup
// card is itself clickable via the same 'open-release' action the compact
// table's group row exposes via its "Open <type> page" link (release-detail
// already resolves a group id the same way it resolves a standalone release
// id). Member rows are NOT separately carded here — cards are the ranked,
// at-a-glance surface; the compact toggle remains the way to expand a group
// inline to its members.
// comparePins — ctx.comparePins (W-INT-4), optional, defaults to [] so every
// pre-existing call site (no compare state threaded yet) renders identically
// (every card's pin button shows the unpinned state). Only used to decide
// each card's aria-pressed/pinned CSS class — the pin/unpin action itself is
// handled by the screen's own 'compare-pin' handler + the shared
// 'compare-unpin' action registered in components/compare-tray.js.
// ctx (W-INT-6, optional, defaults to {}) — needed ONLY so a card's own
// provenance-glyph Lens target (_provGlyphTarget above) can read ctx.lens to
// decide whether ITS OWN Lens should render inline (the same single-open,
// series-name-matched guard goals-section.js uses for the Goals card rail).
export function renderCatalogCards(releases, sort, mediaCache = {}, comparePins = [], ctx = {}) {
  const list = Array.isArray(releases) ? releases : [];
  if (!list.length) return '';
  const plat = activePlatformFilter(list);
  const scoped = plat !== PLATFORM_FILTER_ALL ? plat : null;
  const shown = scoped ? list.filter((r) => _factsOf(r, scoped)) : list;
  const sorted = sortReleases(shown, sort, scoped);
  const pinnedRefs = new Set((Array.isArray(comparePins) ? comparePins : []).filter((p) => p.kind === 'release').map((p) => p.entityRef));
  // W-FIXWAVE (motion cluster, music.U0): the `stagger-list` class token is
  // removed. It gave each card an index-driven entrance delay on route change —
  // a mount stagger, banned outright by the motion law regardless of how short
  // the increment was. Route-gating it to [data-nav="fresh"] limited how OFTEN
  // it fired, not whether it was allowed. The ladder itself is deleted from
  // 00-base.css in the same wave; the catalog now mounts in place.
  return `<div class="mc-grid">${sorted.map((r) => _renderCard(r, mediaCache, pinnedRefs.has(`release:${r.id}`), ctx, scoped)).join('')}</div>`;
}
