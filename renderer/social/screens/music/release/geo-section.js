// screens/music/release/geo-section.js — S9 U8: the "Geography" section on
// Music › release detail.
//
// Contract: docs/v5-redesign/S9-EXPLORE-REDESIGN.md §7 + §3B. Pure HTML-string
// render — no DOM, no `window.api`, no data shaping (adapters/
// release-geo-adapter.js already shaped everything the adapter owns; this
// file only composes markup + the "SEE ALL" expansion toggle it reads off
// `ctx.releaseDetail.geoExpanded`, mirroring the release page's own
// `historyExpanded` pattern — screens/music/release/handlers.js).
//
// Music's OWN section grammar (components/section-grammar.js): a flat
// section, Hanken title + hairline + right-aligned mono honesty note (the
// as-of line) + ONE provenance glyph in the header (§3B: "the instrument gets
// ONE provenance glyph in its section header whose Lens states source
// platform, capture date, and resolution method"). No card shell, no new
// Fraunces anchor.
//
// STATIC BY DATA (§7 round-4 correction): nothing here ever renders a
// movement column, a delta, or trend copy. The live store holds one capture
// day; the honesty note says so in words instead of drawing a flat line.
import { escapeHtml, formatFullNumber } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { section, sectionError } from '../../../components/section-grammar.js';
import { routeAbsence, noCaptureYetState } from '../../../components/absence.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../../components/popover-content.js';
import { worldMapHTML } from '../../../components/geo-map.js';
import { segmented } from '../../../components/controls.js';

// ── the provenance glyph's popover (§3B: source platform, capture date,
// resolution method) — self-registered at import time, the same house
// pattern screens/explore/families/geo.js uses for its own family-local
// keys (registerPopKeys called directly in the family file, not funneled
// through a screen-wide pop-keys.js). Prefix scoped to this panel only, so
// it can never collide with another screen's `music:` keys.
const POP_PREFIX = 'music:relgeo:';

function popArg(v) {
  return encodeURIComponent(v == null ? '' : String(v));
}

function provKey(platformKey, capturedAt, source) {
  return `${POP_PREFIX}${[platformKey, capturedAt, source].map(popArg).join(':')}`;
}

function decodeKey(rest) {
  return String(rest || '').split(':').map((s) => {
    try { return decodeURIComponent(s); } catch (_) { return s; }
  });
}

registerPopKeys({
  [POP_PREFIX]: (rest) => {
    const [platformKey, capturedAt, source] = decodeKey(rest);
    return popKicker('where this geography comes from')
      + popBody(`${platformKey || 'This platform'} reports per-song location on a rolling window, `
        + 'captured by hand — there is no passive collector for it yet, so two captures can never be '
        + 'differenced into a trend.')
      + popMeta(`Captured ${capturedAt || 'an unknown date'}${source ? ` · ${source}` : ''}. The map and the `
        + 'ranked list below draw ONLY this one captured window — nothing here is a movement or a delta.');
  },
});

function whyGlyph(key, aria) {
  return `<button type="button" class="whyq" data-action="pop" data-pop="${escapeHtml(key)}"`
    + ` aria-label="${escapeHtml(aria)}" aria-expanded="false">ⓘ</button>`;
}

// One ranked row. `data-geo-row` is the shared map↔list link key the
// world-map instrument's own `wireWorldMap()` reads (components/geo-map.js) —
// so hovering/pinning a shaded country or a city dot highlights this row, and
// vice versa, with zero extra wiring in this file (it matches on the attribute,
// not the element, so the <tr> → row-list move below is transparent to it).
//
// optimize-16 U2b (item 28): the legacy `<table class="data-table">` is now the
// section grammar's hairline row list (`.rdx-geo*`, 22-music-release.css) with
// ARIA table semantics kept. The value column is headed "Plays", not
// "Listeners": release_geo.listeners holds Apple PLAYS for the song in that
// place (024_release_geo.sql:31, :44) — the old header named a different
// measurement than the number beside it.
function rankedRow(r, idx) {
  const shareText = r.sharePct != null ? fmtPct(r.sharePct) : '—';
  const notOnMap = r.onMap === false
    ? '<span class="geo-notmap" title="Not resolved to a place on the map — still counted below">not on map</span>'
    : '';
  return `<div class="geo-row" data-geo-row="${escapeHtml(r.dataKey)}" role="row">
    <span class="rdx-geo-rank num" role="cell">${idx + 1}</span>
    <span class="rdx-geo-name" role="cell">${escapeHtml(r.name)}${notOnMap}</span>
    <span class="tar num" role="cell">${escapeHtml(formatFullNumber(r.value))}</span>
    <span class="tar num rdx-geo-share" role="cell">${escapeHtml(shareText)}</span>
  </div>`;
}

// Apple's period token (release_geo.period — 'ltd' | 'ytd' | 'lNN') as plain
// words for the value column's header. An unknown token is shown as itself
// rather than guessed at; no token → no qualifier.
function periodWords(period) {
  const p = String(period || '').trim().toLowerCase();
  if (!p) return '';
  if (p === 'ltd') return 'all time';
  if (p === 'ytd') return 'year to date';
  const m = /^l(\d+)$/.exec(p);
  if (m) return `last ${m[1]} days`;
  // optimize-16 U22: Spotify's song-page windows ('last_28_days',
  // 'last_12_months', …) as the same plain words.
  const d = /^last_(\d+)_days$/.exec(p);
  if (d) return `last ${d[1]} days`;
  const mo = /^last_(\d+)_months$/.exec(p);
  if (mo) return `last ${mo[1]} months`;
  return p;
}

// The measurement the value column holds, capitalised for a header ("Plays"
// for Apple, "Streams" for Spotify — the adapter's unitWord, never guessed).
function unitHead(geo) {
  const w = String((geo && geo.unitWord) || 'plays');
  return w.charAt(0).toUpperCase() + w.slice(1);
}

// optimize-16 U22 — the source switch. Shown only when THIS song has a window
// on more than one platform; each option is a fully separate panel VM (the
// adapter's `bySource`), so the switch never blends two platforms' numbers.
function sourceSwitch(geo, active) {
  const sources = Array.isArray(geo.sources) ? geo.sources : [];
  if (sources.length < 2) return '';
  const opts = sources.map((s) => ({ value: s.platformKey, label: s.name || s.platformKey }));
  return `<div class="rdx-geo-source" aria-label="Geography source">${segmented('release-geo-source', opts, active)}</div>`;
}

// Top cities under a COUNTRY-ranked window. The adapter ranks one scope (the
// countries, whose shares are computable); when it also hands over the same
// window's city rows (`geo.cities`, [{ name, region, value }]) they are listed
// here as a second, share-less list — a city's plays are a different
// denominator from the country total, so no share is printed against it. No
// `data-geo-row`: the country choropleth draws no city dots to link to.
// Absent/empty `geo.cities` → nothing (the country list stands alone).
function topCities(geo) {
  const cities = Array.isArray(geo.cities) ? geo.cities.filter((c) => c && c.name) : [];
  if (geo.scopeUsed !== 'country' || !cities.length) return '';
  const unit = unitHead(geo);
  const rows = cities.slice(0, 8).map((c, i) => `<div class="rdx-geo-row rdx-geo-city" role="row">
    <span class="rdx-geo-rank num" role="cell">${i + 1}</span>
    <span class="rdx-geo-name" role="cell">${escapeHtml(c.name)}${c.region ? `<span class="rdx-geo-region">${escapeHtml(c.region)}</span>` : ''}</span>
    <span class="tar num" role="cell">${c.value != null ? escapeHtml(formatFullNumber(c.value)) : '—'}</span>
  </div>`).join('');
  return `
    <div class="rdx-geo-block">
      <h3 class="rdx-sub-title">Top cities</h3>
      <div class="rdx-geo-list rdx-geo-list--cities" role="table" aria-label="${escapeHtml(`Cities ranked by ${unit.toLowerCase()}`)}">
        <div class="rdx-geo-row rdx-geo-city rdx-geo-headrow" role="row"><span role="columnheader">#</span><span role="columnheader">City</span><span class="tar" role="columnheader">${escapeHtml(unit)}</span></div>
        ${rows}
      </div>
    </div>`;
}

// The expanded "SEE ALL" detail's per-scope block — metro / rest-of-country /
// international, the SAME numbers the adapter carried through from geoVM.
// STATIC: one window, one set of shares, never a delta. Omitted entirely
// when there's no home country to break down (e.g. a city-only window).
function scopeBreakdown(geo) {
  if (!geo.homeName) return '';
  const line = (label, value, pct) => `
    <div class="geo-scope-row">
      <span class="geo-scope-label">${escapeHtml(label)}</span>
      <span class="tar num">${value != null ? escapeHtml(formatFullNumber(value)) : '—'}</span>
      <span class="tar num muted">${pct != null ? escapeHtml(fmtPct(pct)) : '—'}</span>
    </div>`;
  const metroLabel = geo.metroNames.length
    ? (geo.metroNames.length === 1 ? geo.metroNames[0] : `${geo.metroNames[0]} metro`)
    : null;
  return `
    <div class="geo-scope-breakdown">
      <div class="geo-scope-title">By place, this window</div>
      ${metroLabel ? line(metroLabel, geo.metro, geo.metroPct) : ''}
      ${line(`Rest of ${geo.homeName}`, geo.restHome, geo.restPct)}
      ${line('International', geo.intl, geo.intlPct)}
    </div>`;
}

/**
 * renderReleaseGeoSection(vm, ctx) → the "Geography" section's HTML string.
 * `vm` is the release-detail page VM (carries `vm.geo`, the panel VM from
 * adapters/release-geo-adapter.js). `ctx.releaseDetail.geoExpanded` (a plain
 * boolean, toggled by the 'release-geo-expand' action) drives the "SEE ALL"
 * in-place expansion.
 *
 * Chassis conformance (Music's THREE-PANE INVARIANT, view.js:762-790): this
 * function ALWAYS returns a section — value, typed-unread, or typed-absent —
 * so the dossier's geometry never depends on whether this data exists.
 */
export function renderReleaseGeoSection(vm, ctx) {
  const baseGeo = vm && vm.geo;
  // optimize-16 U22: the active source (Apple Music · Spotify) lives in the
  // per-screen UI state; an unknown/absent choice falls back to the default.
  const wanted = ctx && ctx.releaseDetail ? ctx.releaseDetail.geoSource : null;
  const geo = (baseGeo && baseGeo.bySource && wanted && baseGeo.bySource[wanted]) || baseGeo;

  if (!geo || geo.unread) {
    return section({
      id: 'rel-geo',
      title: 'Geography',
      body: sectionError('Per-song geography could not be read.', { retryAction: 'release-geo-retry' }),
    });
  }

  if (!geo.available) {
    return section({
      id: 'rel-geo',
      title: 'Geography',
      body: routeAbsence(noCaptureYetState({
        statement: 'No per-song geography captured for this release yet.',
        explanation: 'It comes from a song’s own page in Apple Music for Artists or Spotify for Artists.',
      })),
    });
  }

  const expanded = !!(ctx && ctx.releaseDetail && ctx.releaseDetail.geoExpanded);
  const scopeLabel = geo.scopeUsed === 'city' ? 'city' : 'country';

  // §7: "Apple Music · per-song capture · as of Aug 23 · …" — the exact
  // honesty-note idiom, built from the adapter's own platformName/asOfLabel
  // (never hardcoded).
  // optimize-16 U2b: the closing clause used to read "one capture — movement
  // unlocks with the next". That stopped being true once a second capture day
  // landed (the cloned store holds three for Elias Thorne: Aug 29, Sep 6,
  // Sep 19) — the loader shows the LATEST window only and never compares
  // windows. The clause now states exactly that, which holds for one capture
  // or many.
  const asOfNote = `${geo.platformName || 'Unknown source'} · per-song capture`
    + (geo.asOfLabel ? ` · as of ${geo.asOfLabel}` : '')
    + ' · latest capture only — earlier captures are not compared';

  const glyph = whyGlyph(
    provKey(geo.platformKey || '', geo.capturedAt || '', geo.source || ''),
    'Where this geography comes from',
  );

  // ── S9 live-QA milestone-1 · defect 3 ──────────────────────────────────────
  //
  // `.sg-sec-note` is `white-space: nowrap` (07-section-grammar.css:41) — right
  // for a one-phrase stamp, wrong for THIS note, which is a four-clause honesty
  // sentence ending in the clause that matters most (now "latest capture
  // only — earlier captures are not compared"; see asOfNote above). At the release dossier's centre-pane width the
  // clause ran past the pane and was cut mid-word, so the section stated a
  // capture date and swallowed the reason the reader must not read a trend into
  // it. An honesty clause that only survives at wide viewports is not one.
  //
  // The note is therefore composed HERE, into the section's `control` slot,
  // with the ⓘ after it — the same visual order and the same class, so the
  // mono/tertiary register is unchanged. S9 U6 LIFT: the wrapping override that
  // used to ride as an inline `style` is now `.mrd-geo-note` in
  // `22-music-release.css` (`max-width` in `ch` caps it at roughly two lines at
  // this pane and lets the title keep its own measure).
  const noteHtml = `<span class="sg-sec-note mrd-geo-note">${escapeHtml(asOfNote)}</span>`;

  const rows = expanded ? geo.ranked : geo.topN;
  const tableRows = rows.map((r, i) => rankedRow(r, i)).join('');
  const seeAll = geo.remainderCount > 0
    ? `<button type="button" class="btn sm ghost geo-see-all" data-action="release-geo-expand">`
      + `${expanded ? 'Show top 8' : `SEE ALL ${geo.ranked.length} →`}</button>`
    : '';

  const mapHTML = worldMapHTML(geo.points, {
    id: 'rel-geo',
    color: 'var(--chart-1)',
    cluster: 0,
    label: `${geo.title || 'This release'}’s captured ${scopeLabel} geography`,
  });

  const scopeWord = scopeLabel === 'city' ? 'City' : 'Country';
  const unit = unitHead(geo);
  const valueHead = periodWords(geo.period) ? `${unit}, ${periodWords(geo.period)}` : unit;
  const body = `
    ${sourceSwitch(baseGeo, geo.platformKey)}
    <div class="geo-panel" data-geo-instrument>
      ${mapHTML ? `<div class="geo-map-wrap">${mapHTML}</div>` : ''}
      <div class="rdx-geo-block">
        <div class="rdx-geo-list" role="table" aria-label="${escapeHtml(`${scopeWord === 'City' ? 'Cities' : 'Countries'} ranked by ${unit.toLowerCase()}`)}">
          <div class="rdx-geo-row rdx-geo-headrow" role="row"><span role="columnheader">#</span><span role="columnheader">${scopeWord}</span><span class="tar" role="columnheader">${escapeHtml(valueHead)}</span><span class="tar" role="columnheader">Share</span></div>
          ${tableRows}
        </div>
        ${seeAll}
      </div>
      ${topCities(geo)}
      ${expanded ? scopeBreakdown(geo) : ''}
    </div>`;

  return section({
    id: 'rel-geo',
    title: 'Geography',
    // `note` is deliberately NOT passed: the same string is rendered through
    // `control` above so it can wrap. Passing both would print it twice.
    control: noteHtml + glyph,
    body,
  });
}
