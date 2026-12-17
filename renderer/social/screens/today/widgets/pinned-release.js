// screens/today/widgets/pinned-release.js — U-23 · Catalog batch.
//
// PORTED FROM TODAY-REFINED.html:3667-3719 (`WIDGETS['pinned-release']`) and its
// renderer `pinnedReleaseHTML()` at :4995-5042, with the `.prel` / `.prel.prc1`
// / `.prel.prline` / `.prel.prtall` CSS at :679-685 and :1253-1263.
//
// ── THE DATA ────────────────────────────────────────────────────────────────
//
// Map §1 Data-source: `window.api.v2.discography.releaseDetail(id)`, reached
// through the EXISTING adapter `loadReleaseDetailVM` (the renderer law keeps the
// IPC boundary in `adapters/**`). The catalogue itself comes from this batch's
// shared lane in `streaming-snapshot.js` — the release PICKER needs it, and a
// cfg knob's `options()` is synchronous, so the seam alone cannot feed it.
//
//   detail.total.total    the last cumulative capture, formatted by the adapter
//   detail.history[]      the weekly capture rows: `weekDate` (real ISO),
//                         `delta` (signed, null on the oldest row), `measured`
//   release.spark[]       the release's own weekly cumulative capture series
//   release.platformShares[]  per-platform totals WITH their own capture dates
//
// TWO TYPED OUTCOMES FOR THE CHANGE CHIP, NEVER ONE. A single capture does NOT
// print a zero change — a zero change means "measured, and it did not move",
// which is a different statement and the one this card must not fake.
//
// THE COVER. `resolveArtworkUrl` answers only for artwork this renderer can
// actually show; anything else draws the TINTED FALLBACK. It never borrows
// another release's cover, which is the whole rule this template states.
//
// No DOM, no `await` in `render()`, no `window.api`, no wall clock, no inline
// `on*`.

import { registerWidget } from '../board.js';
import { activeWorkspaceName } from '../workspace.js';
import { absentHere, noData } from '../../../components/absence.js';
import { moreLink } from '../../../components/chips.js';
import { sparkArea } from '../../../components/charts-svg.js';
import { withEndpoint } from '../spark-end.js';
import { escapeHtml, resolveArtworkUrl } from '../../../lib.js';
import { platformBrandGlyph } from '../../../components/platform.js';
import { dsp } from '../../../adapters/_shared/format.js';
import { datasetDate } from '../../../adapters/_shared/dataset-clock.js';
import { loadReleaseDetailVM } from '../../../adapters/discography-adapter.js';
import { loadCatalog, catalogReleases, catalogRelease, catalogReleaseTitle } from './streaming-snapshot.js';

function ws() { return activeWorkspaceName() || 'this workspace'; }

const TO_MUSIC = { action: 'route', data: { route: 'music' } };

/**
 * latestHistory(detail) → the newest weekly capture row, or null.
 * The read model's `history` order is not part of its contract, so the newest
 * row is found BY DATE rather than by position — a card that trusted the array
 * order would print the oldest capture under the newest capture's label.
 */
function latestHistory(detail) {
  const rows = (detail && Array.isArray(detail.history)) ? detail.history : [];
  let best = null;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r || !r.weekDate) continue;
    if (!best || String(r.weekDate) > String(best.weekDate)) best = r;
  }
  return best;
}

/**
 * deltaTone(formatted) → 'up' | 'dn' | 'flat' for the `.kd` chip.
 *
 * FIX (U-23 verify finding 2). The tone was read off the first character alone,
 * so the adapter's DELIBERATE "+0" — emitted for a week that was measured and
 * did not move (`adapters/discography-adapter.js:1291-1295`) — rendered in the
 * gain tone, colouring a flat week green. Flat is its own state in the artifact
 * (`TODAY-REFINED.html:5007`: `c > 0 ? 'up' : c < 0 ? 'dn' : 'flat'`) and this
 * batch's CSS already declares `.kd.flat`; only the emitter was missing.
 *
 * The formatted string is the only carrier the row exposes, so the zero is
 * matched on the string: any signed or bare zero ("+0", "0", "−0", "0.0") is
 * flat. It is NOT the same as `.kd.none`, which means "no prior capture to
 * difference" — an unmeasured absence rather than a measured zero.
 */
function deltaTone(formatted) {
  const text = String(formatted == null ? '' : formatted).trim();
  if (/^[+\-−]?0(?:[.,]0+)?$/.test(text)) return 'flat';
  const first = text.charAt(0);
  return (first === '−' || first === '-') ? 'dn' : 'up';
}

function artHTML(rel, detail) {
  const raw = (rel && rel.artworkUrl) || (detail && detail.artworkUrl) || null;
  const src = resolveArtworkUrl(raw, {});
  if (src) {
    return '<span class="pra"><img src="' + escapeHtml(src) + '" alt="" aria-hidden="true"></span>';
  }
  // The tinted fallback. It carries no picture at all, on purpose: a stand-in
  // image would be a claim about this release's artwork that this app cannot make.
  return '<span class="pra praf" aria-hidden="true"></span>';
}

registerWidget('pinned-release', {
  // 2026-09-27 optimize-16 widgets: merged into `release`. Hidden from the
  // add gallery/dock; the code stays and migration.js pass 3 maps existing
  // placements onto `release`.
  hidden: true,
  multi: true,

  /* B13: cfg-driven — the title IS the release name. Until the catalogue has
     been read the template's own noun stands in; it is never another release's
     name and never a raw id. */
  tray: 'Pinned release',
  title(cfg) { return catalogReleaseTitle(cfg && cfg.release) || 'Pinned release'; },

  kicker(cfg) {
    const r = catalogRelease(cfg && cfg.release);
    if (!r) return 'no release selected';
    const type = r.releaseType ? String(r.releaseType) : 'release';
    return r.releaseDate ? (type + ' · released ' + String(r.releaseDate).slice(0, 10)) : type;
  },

  /* RECORDED DEVIATION (L1) — D-U23-6 (shared with `head-to-head` and
     `top-movers`). The artifact stamps this card with the ENTITY's own capture
     date (TODAY-REFINED.html:3676). The head builder resolves `stamp` from
     (cfg, item) alone — it never sees the reading — so an entity-dated stamp
     here could only be produced by a wall-clock read or by a value the head
     does not hold. It is therefore the dataset date (RUL-2026-0817-08, the one
     UTC dataset clock), and the RELEASE's own capture date is printed on the
     card face instead, in the `cumulative · weekly capture …` line, where it is
     resolved from the reading that carries it. */
  stamp: () => datasetDate(),

  /* The method, as a rule rather than an enumeration: the head builder resolves
     `note` from (cfg, item) alone, so a note quoting this release's figures
     would be inventing them. */
  note: 'The headline is this release’s LAST CUMULATIVE CAPTURE — the total across every platform this '
    + 'app holds a capture for. No platform reports that figure; it is computed here and labelled as '
    + 'computed. The per-platform totals underneath were captured on their OWN dates, which differ from '
    + 'each other and from the headline’s, so the two are never presented as one number. '
    + 'The change chip is the difference between the last TWO weekly captures — a measured change, never '
    + 'a rate and never a projection; a release with one capture prints no change rather than a zero. '
    + 'The series is this release’s own weekly cumulative captures: the points ARE the captures and '
    + 'nothing is interpolated between them. Where this app holds no cover for the release the card '
    + 'draws the tinted fallback rather than borrowing another release’s artwork.',

  cat: 'Catalog',
  desc: 'One release, pinned — its cumulative streams, the change at the last capture, and its own weekly series.',
  sizes: ['1x1', '2x1', '1x2'],
  /* WAVE-B-3 · the declared size window. `2x1` is the default — the stock
     board's own placement, and the smallest size that holds the cover, the
     headline and the change chip together. */
  defaultSize: '2x1',

  cfgDefault() { return { release: null, style: 'number' }; },

  cfgSchema: [
    {
      key: 'release',
      label: 'Release',
      kind: 'choice',
      options() {
        const list = catalogReleases();
        /* An empty control that says why is a fact and a missing control is a
           guess: the row is SHOWN, disabled, carrying its own reason. */
        if (!list.length) {
          return [{
            v: '__none',
            lbl: 'No releases read',
            disabled: true,
            reason: 'No release catalogue for ' + ws() + ' has been read on this board yet. The picker is '
              + 'shown rather than the row vanishing, because an empty control that says why is a fact and '
              + 'a missing control is a guess.',
          }];
        }
        return list.map((r) => ({ v: r.id, lbl: r.title }));
      },
    },
    {
      key: 'style',
      label: 'Presentation',
      kind: 'choice',
      options() {
        /* Exclusive per size, for the same reason the account card's is: the
           matrix fixes what each box must hold, and a knob that could empty a
           box or overflow one is not a choice, it is a defect with a chip. */
        return [
          { v: 'number', lbl: 'Number', allowed(sz) { return sz !== '1x2'; } },
          { v: 'spark', lbl: 'Number + series + platforms', allowed(sz) { return sz === '1x2'; } },
        ];
      },
    },
  ],

  load(cfg, api) {
    const accountId = api && api.accountId;
    const id = cfg && cfg.release;
    return loadCatalog(accountId).then((catalog) => {
      if (!id || id === '__none') return { catalog: !!catalog, detail: null };
      return loadReleaseDetailVM(accountId, id).then((detail) => ({ catalog: !!catalog, detail: detail || null }));
    });
  },

  /* B12 BUDGET — pinned-release.
       1x1 : art 54px · number · delta chip (the chip may not wrap)
       2x1 : art · number · delta on ONE line
       1x2 : art 70px · number · delta · the capture series · 2 PER-PLATFORM
             ROWS + `+N`
     1x2 is the size that has to earn its box: without the series and the
     platform rows it renders the same content as 1x1 in twice the height, which
     is the underfill the matrix flags. Where the series or the split is not
     held, the card STATES that rather than padding. */
  render(cfg, item, data) {
    const size = (item && item.size) || '1x1';
    const id = cfg && cfg.release;

    if (!id || id === '__none') {
      if (data && !catalogReleases().length) {
        return absentHere('releases',
          'A pinned release names one release out of this artist’s catalogue, and this dataset holds no '
          + 'release for it to name.',
          { workspace: ws(), size, stampIso: datasetDate() });
      }
      return noData('No release is selected.',
        'Pick one in Edit widget. The card does not choose a release for you.', { size });
    }

    const detail = data && data.detail;
    const rel = catalogRelease(id);
    if (!detail) {
      return absentHere('capture series for this release',
        'This release is in the catalogue, but the reading behind it holds no capture to report.',
        { workspace: ws(), size, stampIso: datasetDate() });
    }

    const headline = (detail.total && detail.total.total) ? String(detail.total.total) : '—';
    const last = latestHistory(detail);

    // THREE typed outcomes, not two. A single capture does NOT print a zero
    // change — and a MEASURED zero is not a gain either.
    const chip = (last && last.delta)
      ? '<span class="kd ' + deltaTone(last.delta) + '">' + escapeHtml(String(last.delta)) + '</span>'
      : '<span class="kd none">one capture · no change measurable</span>';

    const capline = last && last.weekDate
      ? '<div class="prm">cumulative · weekly capture ' + dsp(last.weekDate) + '</div>'
      : '<div class="prm">cumulative · capture date not carried on this reading</div>';

    const cls = size === '1x2' ? 'prel prtall' : size === '2x1' ? 'prel prline' : 'prel prc1';
    const head = '<div class="' + cls + '">' + artHTML(rel, detail)
      + (size === '1x1' ? '' : capline)
      + '<div class="prv">' + escapeHtml(headline) + '</div>'
      + '<div class="prc">' + chip + '</div>'
      + '</div>';
    if (size !== '1x2') return head;

    // ── 1x2 · the series and the per-platform rows ──────────────────────────
    const values = (rel && Array.isArray(rel.spark)) ? rel.spark.filter((v) => Number.isFinite(Number(v))) : [];
    const rows = (detail.history || []).filter((h) => h && h.weekDate)
      .slice().sort((a, b) => (String(a.weekDate) < String(b.weekDate) ? -1 : 1));
    // The measured flags are zipped onto the series ONLY when the two are the
    // same length. They come from two fields of one read, but the read model
    // does not promise they are index-aligned, and marking the wrong point as
    // carried-forward would be a claim about which captures happened.
    const opts = { pad: 3, color: 'var(--chart-1)' };
    if (rows.length === values.length && values.length) {
      opts.measured = rows.map((h) => h.measured !== false);
      opts.dates = rows.map((h) => String(h.weekDate));
    }
    const svg = values.length >= 2 ? withEndpoint(sparkArea(values, 240, 34, opts)) : '';
    const series = svg
      ? '<div class="prspark">' + svg + '</div>'
      // FIX (W1b verdict #3). The artifact states the date of the one capture
      // it does hold (`TODAY-REFINED.html:5023-5025`: `'Fewer than two captures
      // — no series to draw. Last capture ' + dspRaw(last[0]) + '.'`); the port
      // had dropped that clause although `last.weekDate` is resolved above.
      // The zero-capture case cannot borrow it, so it names its own absence the
      // way the sibling `head-to-head.js:381` names the same one.
      // The prose is a static literal; the only external byte is the date, and
      // `dsp()` escapes it (and holds it unbreakable) on the way out — the same
      // call the capline two blocks up already makes, so it is not re-escaped.
      : '<div class="kdn">Fewer than two captures — no series to draw.'
        + (last && last.weekDate
          ? ' Last capture ' + dsp(last.weekDate) + '.'
          : ' No capture is held for this release at all.')
        + '</div>';

    const plats = (rel && Array.isArray(rel.platformShares) ? rel.platformShares : [])
      .slice().sort((a, b) => Number(b.total) - Number(a.total));
    const shown = plats.slice(0, 2);
    const rest = plats.length - shown.length;
    const prows = shown.length
      ? '<div class="prows prc">' + shown.map((p) => '<div class="prow">'
        + '<span class="prg">' + platformBrandGlyph(p.platformKey, 15) + '</span>'
        + '<span class="prn">' + escapeHtml(String(p.name || '')) + '</span>'
        + '<span class="prvv">' + escapeHtml(String(p.totalFormatted || '')) + '</span>'
        + '</div>').join('') + '</div>' + moreLink(rest, TO_MUSIC, 'platforms')
      : '<div class="prows prc"><div class="kdn">'
        + 'No per-platform split is held for this release, so none is drawn.'
        + '</div></div>';

    return head + series + prows;
  },
});
