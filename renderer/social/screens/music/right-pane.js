// screens/music/right-pane.js — PORT UNIT U-41, the contract's THIRD PANE
// (`#rightpane`, MUSIC-CATALOG-REFINED.html:290, :787-831).
//
// U-40 shipped the chassis two-column and left `.mus-page--3` defined-but-
// unused as the single class this unit switches on (its SD-U40-1). This file
// is that third column's content: RELEASE FACTS · TRACKLIST · SIGNALS.
//
// Density floor, itemised so the reconcile is countable:
//   ~10 fact rows   Artist · Type · Released · Label · Distributor · ISRC ·
//                   Spotify ID · Apple ID · Source · Status. Source drops to
//                   9 rows whenever the release has a top-right sync stamp
//                   (B237, RES-B residual) — it folds into that stamp's ⓘ
//                   instead, via the exported `releaseSources(vm)`, and stays
//                   here only for a release that has never synced at all.
//   3 status badges LIVE / UNRELEASED / NO DATA
//   tracklist rows  per member, with the per-track ISRC miss line
//   3 signal groups Reach · Intent & superfans · Gatekeeper-driven
//
// THE MISS PATTERN IS THE POINT (port map, verbatim): "The miss pattern is
// `not on file  add` throughout — never a blank, never a zero." It applies to
// Label, Distributor, ISRC, Spotify ID, Apple ID and the released-date
// fallback, and per-track as `ISRC not on file add`. A field this product has
// never captured says so; it does not render an em dash and it does not render
// a zero.
//
// RECORDED DEVIATION D-U41-4 (see release-detail.js's header for the full
// list): the artifact's `add` is an inert `<span>` with no handler anywhere in
// that file. Shipping an inert affordance is a dead control, which this
// codebase has a standing ledger against, so `add` is a REAL door here — the
// 'music:release-add' ⓘ registered by release-detail.js, which names where the
// field is actually entered. The words `not on file` and `add` are unchanged.
//
// RECORDED DEVIATION D-U41-7: two of the artifact's ten fact rows have no
// field ANYWHERE in the release read model — Label and Distributor are not
// columns, not payload keys, not derivable (checked against
// electron/v2/read-models/discography-read-model.js). They are ported as drawn
// and they are ALWAYS the miss line, which is the honest rendering of a field
// the product has never collected. Recorded so the reconcile is not read as an
// accident. Spotify ID / Apple ID are the same case one step softer: the read
// model carries the Spotify Web-API `isrc` but no service IDs, so those two
// rows are the miss line until a channel supplies them (SD-U41-2).
//
// SD-U41-3: the artifact's final `refined design · picks D1-C D2-B …` footer
// kicker is a DEMO SIGNATURE (its own design-round provenance plus the literal
// "all figures real (fanmetrics.sqlite, captured through 2026-08-06)"),
// not a product surface. It is deliberately NOT ported: a hardcoded capture
// date printed as a freshness claim is exactly the L2 failure the campaign
// preamble names as the worst outcome of the night. The pane's real
// provenance already ships on the panels beside it.
//
// Pure strings. No await, no window.api, no DOM, no wall clock.

import { escapeHtml, getPlatformMeta } from '../../lib.js';
import { platformMark } from '../../components/platform.js';
import { dspRaw } from '../../adapters/_shared/format.js';
import { releaseStatus } from './release-detail.js';
// U2.4 (audit — Release dossier coexistence): the tracklist absorbed the
// retired dossier members card's per-track figures and drill-in, so it needs
// that card's own two primitives.
import { deltaSpan } from '../../components/ui.js';
import { releaseDeepLinkHref } from '../../core/drill-stack.js';

// ── the miss line, one implementation, six call sites ───────────────────────
function _miss(what) {
  return `<span class="v miss mrp-miss">not on file <button type="button" class="add mrp-add"`
    + ` data-action="pop" data-pop="music:release-add"`
    + ` aria-label="${escapeHtml(`Where ${what} comes from`)}">add</button></span>`;
}

function _fact(key, valueHtml) {
  return `<div class="fact mrp-fact"><span class="k">${escapeHtml(key)}</span>${valueHtml}</div>`;
}

function _mono(value) {
  return `<span class="v mono mrp-mono">${escapeHtml(String(value))}</span>`;
}

/**
 * releaseSources(vm) → the distinct, humanised capture sources behind this
 * release's own metric points (e.g. ['Passive capture', 'Official API']).
 * Exported so release/view.js's top-right stamp can fold this exact list
 * into its ⓘ instead of the pane restating it inline (B237, RES-B residual)
 * — one computation, two call sites, never two different answers.
 */
export function releaseSources(vm) {
  return [...new Set(((Array.isArray(vm.table) ? vm.table : []))
    .map((r) => (r && r.source ? String(r.source) : null))
    .filter((s) => s && s !== '—'))];
}

// ── status badge — the artifact's three, and only its three ─────────────────
const STATUS_BADGES = Object.freeze({
  live: { label: 'Live', cls: 'rise' },
  unreleased: { label: 'Unreleased', cls: 'flat' },
  nodata: { label: 'No data', cls: 'flat' },
});

function _statusBadge(vm) {
  const key = releaseStatus(vm);
  const b = STATUS_BADGES[key] || STATUS_BADGES.nodata;
  return `<span class="v"><span class="db mrp-db mrp-db--${escapeHtml(b.cls)}">${escapeHtml(b.label)}</span></span>`;
}

// ── facts ───────────────────────────────────────────────────────────────────
function _facts(vm, ctx) {
  const trackCount = (vm.isGroup && Number.isFinite(Number(vm.memberCount))) ? Number(vm.memberCount) : 0;

  const typeText = vm.isGroup
    ? `${vm.typeLabel || 'Release'}${trackCount ? ` · ${trackCount} track${trackCount === 1 ? '' : 's'}` : ''}`
    : (vm.releaseType || null);

  // Provenance of the release's own metric points, distinct + humanised by the
  // base adapter (`sourceToLabel`). Several services reporting through
  // different doors is a real answer and is printed as one.
  const sources = releaseSources(vm);

  const artist = ctx && ctx.artistName ? String(ctx.artistName) : null;

  /* B224 (POLISH ITER-1, L10) · SIX IDENTICAL MISS ROWS ARE ONE FACT.
     Measured before (1440): the pane opened on ten fact rows of which SIX in
     a row read "not on file  add" — Released, Label, Distributor, ISRC,
     Spotify ID, Apple ID — followed by five tracklist rows each reading
     "ISRC not on file  add". Eleven rows, one fact, at the top of a pane whose
     scrollHeight was 1,295 against a 768 viewport. DESIGN-STANDARD §7
     (progressive disclosure; long tails collapse behind disclosures with their
     totals on the summary line) and §4 (three label levels max).
     Nothing is hidden and nothing is softened: the count and the field NAMES
     are on the collapsed summary line, and every original row — miss wording,
     `add` door and all — is one click away, verbatim. */
  const present = [];
  const missing = [];
  const put = (key, valueHtml, isMiss) => (isMiss ? missing : present).push({ key, html: _fact(key, valueHtml) });

  put('Artist', artist ? `<span class="v">${escapeHtml(artist)}</span>` : _miss('the artist name'), !artist);
  put('Type', typeText ? `<span class="v">${escapeHtml(typeText)}</span>` : _miss('the release type'), !typeText);
  put('Released', vm.releaseDate ? `<span class="v">${escapeHtml(dspRaw(vm.releaseDate))}</span>` : _miss('the release date'), !vm.releaseDate);
  put('Label', _miss('the label'), true);
  put('Distributor', _miss('the distributor'), true);
  put('ISRC', vm.isrc ? _mono(vm.isrc) : _miss('the ISRC'), !vm.isrc);
  put('Spotify ID', _miss('the Spotify ID'), true);
  put('Apple ID', _miss('the Apple ID'), true);
  /* B237 (POLISH ITER-1, L10 + RES-B RESIDUAL) · SOURCE FOLDS INTO THE STAMP.
     Measured before: this row's mono value ("Passive capture · Official API")
     was its own provenance register — 11.5px, normal tracking — distinct from
     every other freshness/provenance mono line on the route (§10: register
     and consistency, not just presence). release/view.js's top-right stamp
     now carries this exact list inside its ⓘ (`music:release-provenance:`,
     release-detail.js) whenever the release HAS a stamp to carry it on
     (`vm.lastSyncedAgo`). When there is no stamp — this release has never
     synced at all — there is nothing for a ⓘ to disclose, so the row stays
     here as the honest miss line (`not on file  add`), which is exactly what
     the stamp could not carry (the note above this list: card-body footnotes
     keep only what the stamp cannot). */
  if (!vm.lastSyncedAgo) {
    put('Source', sources.length ? _mono(sources.join(' · ')) : _miss('the capture source'), !sources.length);
  }
  put('Status', _statusBadge(vm), false);

  const openRows = present.map((f) => f.html).join('');
  if (missing.length < 3) return openRows + missing.map((f) => f.html).join('');

  const names = missing.map((f) => f.key).join(' · ');
  return openRows
    + `<details class="mrp-miss-group">
        <summary class="mrp-miss-summary">
          ${/* optimize-16 U2b (item 29): the summary row sat on the fact
               ladder with NO label — it read "›  5 not on file" beside an
               empty key column. It now carries a real key like every other
               fact row; the count, the field names and the disclosure are
               unchanged. "details", not "identifiers": Label and Distributor
               are on this list and are not identifiers. */''}<span class="k mrp-miss-k">Missing details</span>
          <span class="mrp-miss-n">${escapeHtml(String(missing.length))} not on file</span>
          <span class="mrp-miss-names">${escapeHtml(names)}</span>
        </summary>
        ${missing.map((f) => f.html).join('')}
      </details>`;
}

// ── tracklist ───────────────────────────────────────────────────────────────
// Members come from the manual release-group record (`v2.releaseGroups`), which
// is the port map's own instruction: "real grouping comes from releaseGroups.
// Where a release has no group record it renders as itself." A non-group
// release therefore has no tracklist ON FILE — which is a different fact from
// having no tracks, and is worded as the artifact words it.
function _tracklist(vm) {
  const members = (vm.isGroup && Array.isArray(vm.members)) ? vm.members : [];
  if (!members.length) {
    return `<div class="tlnote mrp-tlnote">no tracklist on file — <button type="button" class="mrp-add" data-action="pop" data-pop="music:release-add" aria-label="Where a tracklist comes from">add tracks</button></div>`;
  }
  /* B224, second site. The per-track ISRC line is UNCONDITIONAL — this product
     captures no per-track ISRC at all, so every track printed the identical
     "ISRC not on file  add" span, five times, beside five different titles.
     Five renderings of one fact (§7; §10 states a fact once, in the register
     that fits it). It is stated once for the whole tracklist, in the note that
     already carries the per-track-streams gap, and keeps its `add` door. */
  /* U2.4 (audit — Release dossier coexistence). The pane used to print each
     member's NUMBER + TITLE here while the dossier's "Songs on this {type}"
     card, ~340px to the left in the same composition, printed the SAME number
     and title plus that track's total streams, its weekly delta and a drill-in
     into its own page. One track, two rows, neither complete. The card is
     retired from the pane (release/view.js's `paneMode` branch) and its three
     extra columns land here, so the tracklist states each track exactly once
     and carries strictly more than either surface did alone. Each row is the
     same delegated `open-release` drill the card's row was — same action, same
     drill dataset, same deep link. */
  const rows = members.map((m, i) => {
    const total = m.total ? `<span class="sv mono mrp-tr-v">${escapeHtml(String(m.total))}</span>` : '';
    const week = (m.week && m.week !== '—')
      ? `<span class="mrp-tr-d">${deltaSpan(m.week, m.weekTone)}</span>`
      : '';
    const name = [m.title, m.total ? `${m.total} total streams` : null]
      .filter(Boolean).join(', ');
    return `
    <a class="tr mrp-tr mrp-tr--link" data-action="open-release" data-drill data-drill-mode="descend"
      data-entity-ref="release:${escapeHtml(String(m.id))}" data-release-id="${escapeHtml(String(m.id))}"
      href="${escapeHtml(releaseDeepLinkHref(m.id))}" aria-label="${escapeHtml(name)}">
      <span class="no">${escapeHtml(String(i + 1).padStart(2, '0'))}</span>
      <span class="mrp-tr-t">${escapeHtml(String(m.title || 'Untitled'))}</span>
      ${total}${week}
    </a>`;
  }).join('');
  /* The per-track-streams gap note is now CONDITIONAL. It used to be
     unconditional, which became false the moment the member rows above started
     carrying a real per-track total: a surface must not state "never captured"
     beside the number it just printed. It renders only while no member on the
     list carries one — which is still the common case for a release whose
     group record exists but whose members were never captured. */
  const anyTotal = members.some((m) => !!m.total);
  const streamsNote = anyTotal
    ? ''
    : `<div class="tlnote mrp-tlnote">per-track streams: never captured — see <button type="button" class="mrp-add" data-action="pop" data-pop="music:release-add" aria-label="Why per-track streams are not captured">prerequisites</button></div>`;
  return `${rows}<div class="tlnote mrp-tlnote">no track carries an ISRC on file — <button type="button" class="mrp-add" data-action="pop" data-pop="music:release-add" aria-label="Where a track ISRC comes from">add</button></div>`
    + streamsNote;
}

// ── signals, grouped by meaning ─────────────────────────────────────────────
// The read model ships signals per PLATFORM ({platformKey, name, metrics:[{
// label, value, tone}]}); the artifact groups them by MEANING. The map below
// is that regrouping and nothing else — it never invents a metric, never
// recomputes a value, and a label it does not recognise is NOT forced into one
// of the three groups (it lands in a fourth, explicitly-named group, because
// silently filing an unknown signal under "Reach" would be a claim about what
// that number means).
const SIGNAL_GROUPS = Object.freeze([
  {
    id: 'reach',
    title: 'Reach',
    sub: 'how many, how far — beyond the stream counts',
    labels: ['Listeners (28d)', 'Video views', 'Canvas views', 'Radio spins', 'Interactive plays'],
  },
  {
    id: 'intent',
    title: 'Intent & superfans',
    sub: 'signals someone chose this on purpose',
    labels: ['Saves', 'Saves (28d)', 'Super listeners', 'Superfans', 'Fans', 'Thumbs up',
      'Thumbs down', 'Purchases (iTunes)', 'Shazams', 'Alexa voice requests',
      'Daily Voice Index', 'Station adds'],
  },
  {
    id: 'gate',
    title: 'Gatekeeper-driven',
    sub: 'placements and programming, not organic pull',
    labels: ['Playlist adds', 'Source · active'],
  },
]);

const OTHER_GROUP = Object.freeze({
  id: 'other',
  title: 'Other captured signals',
  sub: 'captured for this release, not yet classified by meaning',
  labels: [],
});

/**
 * groupSignals(signals) → [{ id, title, sub, rows }] for the non-empty groups.
 * PURE. Exported so the regrouping can be executed and asserted on its own.
 */
export function groupSignals(signals) {
  const list = Array.isArray(signals) ? signals : [];
  const buckets = new Map();
  const put = (groupId, row) => {
    if (!buckets.has(groupId)) buckets.set(groupId, []);
    buckets.get(groupId).push(row);
  };
  for (const sig of list) {
    if (!sig || !Array.isArray(sig.metrics)) continue;
    const platformKey = String(sig.platformKey || '');
    const name = sig.name || getPlatformMeta(platformKey).name;
    for (const m of sig.metrics) {
      if (!m || m.value == null) continue;
      const label = String(m.label || '');
      const group = SIGNAL_GROUPS.find((g) => g.labels.includes(label));
      put(group ? group.id : OTHER_GROUP.id, {
        platformKey, platformName: name, label, value: String(m.value),
      });
    }
  }
  return [...SIGNAL_GROUPS, OTHER_GROUP]
    .filter((g) => (buckets.get(g.id) || []).length)
    .map((g) => ({ id: g.id, title: g.title, sub: g.sub, rows: buckets.get(g.id) }));
}

function _signals(vm) {
  const groups = groupSignals(vm.signals);
  /* B224, third site. Measured before: the pane ran SIX flat sections and ~40
     rows at rest — RELEASE FACTS (9) · TRACKLIST·5 (5) · REACH (2) · INTENT &
     SUPERFANS (3) · GATEKEEPER-DRIVEN (1) · OTHER CAPTURED SIGNALS (4) — with
     no primary focus and six type registers. DESIGN-STANDARD §7: progressive
     disclosure, at most three visual registers at rest, ONE primary focus per
     state. RELEASE FACTS and TRACKLIST stay open — they are what the pane is
     FOR. The four signal groups collapse, each carrying its own COUNT on the
     summary line so the collapsed state still states how much is inside; the
     group's meaning sentence rides the same line rather than a second row. */
  if (groups.length) {
    return groups.map((g) => `
      <details class="mrp-siggroup">
        <summary class="mrp-sigsum">
          <span class="sect mrp-sect mrp-sect--sum">${escapeHtml(g.title)}</span>
          <span class="mrp-sig-n">${escapeHtml(String(g.rows.length))}</span>
          <span class="tlnote mrp-tlnote mrp-sub">${escapeHtml(g.sub)}</span>
        </summary>
        ${g.rows.map((r) => `
        <div class="sig-row mrp-sig">
          <span class="sl mrp-sl">${platformMark(r.platformKey, 14)}<span class="sr-only">${escapeHtml(r.platformName)}</span></span>
          <span class="sn">${escapeHtml(r.label)}</span>
          <span class="sv mono">${escapeHtml(r.value)}</span>
        </div>`).join('')}
      </details>`).join('');
  }
  // The artifact renders the "none yet" line ONLY when the release is live —
  // for an unreleased release there is nothing to have captured, so claiming
  // "none captured yet" would misread as a gap rather than as a non-event.
  if (releaseStatus(vm) !== 'live') return '';
  return `<div class="sect mrp-sect">Signals</div>
    <div class="tlnote mrp-tlnote">no engagement signals captured for this release yet</div>`;
}

/**
 * renderMusicRightPane(vm, ctx) → the third pane, as one string.
 * '' for no VM — the host decides whether to switch `.mus-page--3` on at all,
 * so an absent release never leaves an empty 340px column behind.
 */
export function renderMusicRightPane(vm, ctx = {}) {
  if (!vm) return '';
  const members = (vm.isGroup && Array.isArray(vm.members)) ? vm.members : [];
  return `
    <div class="mrp">
      <div class="sect mrp-sect mrp-sect--first">Release facts</div>
      ${_facts(vm, ctx)}
      <div class="sect mrp-sect">${escapeHtml(`Tracklist${members.length ? ` · ${members.length}` : ''}`)}</div>
      ${_tracklist(vm)}
      ${_signals(vm)}
    </div>`;
}
