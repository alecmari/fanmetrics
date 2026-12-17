// screens/today/widgets/top-movers.js — U-23 · Catalog batch.
//
// PORTED FROM TODAY-REFINED.html:3813-3937 (`WIDGETS['top-movers']`), its
// renderers `topMovers()` / `topMoversHTML()` at :5146-5199 and the chart-week
// block at :5236-5345, with the `.mv` / `.mv.mvc` / `.mv.mv1` / `.mvfoot` CSS at
// :696-709 and :1274-1282.
//
// ── THE RULE THIS WIDGET IS ─────────────────────────────────────────────────
//
// Every entity whose OWN capture series holds at least two captures inside the
// window, ranked by the ABSOLUTE size of the change between the first and last
// of them. Rank is by movement, so a large loss outranks a small gain and the
// sign is printed on every row.
//
// THE EXCLUSION IS THE POINT. An entity with nothing to subtract from LEAVES THE
// RANKING ENTIRELY rather than being ranked at zero, and the count of the ones
// that left is stated. "Not measured" and "did not move" are different
// statements and this card never merges them.
//
// ── THE DATA ────────────────────────────────────────────────────────────────
//
// Map §1 Data-source, both through EXISTING adapters (the renderer law keeps
// every IPC boundary in `adapters/**`):
//
//   scope=releases  `loadCatalog(accountId, windowDays)` — streaming-snapshot's
//                   shared single-flight lane over `loadDiscographyVM` →
//                   `releases[].combinedGain.gain` (numbers-17 U5: the
//                   release's COMBINED gain, each service over its own dates,
//                   added by the read model), else its `weekAbs`, over THIS
//                   window (windowed by `windowDays`), `null` where there is no
//                   prior reading inside it. That null IS the exclusion: the
//                   row leaves the ranking instead of being ranked at zero.
//                   The row's ⓘ carries the per-service breakdown when the
//                   read carries `combinedGain.breakdown`.
//   scope=accounts  `loadTrendsVM(accountId, { rangeDays })` → `platforms[]`
//                   with their own follower capture points. Fewer than two
//                   points inside the window is the same exclusion.
//
// ── THE CHART-WEEK FORM HAS NO READ MODEL, AND SAYS SO (S1) ────────────────
//
// `style: 'chart'` ranks releases by the difference between two CONSECUTIVE
// WEEKLY CUMULATIVE CAPTURES, and prints last week's rank and a weeks-on count
// beside it. That needs a per-release, per-capture-week NUMERIC gain series for
// the whole catalogue in one read. Nothing in the tree exposes one:
// `discography.load`'s `releases[].spark` carries values with NO capture dates,
// and `discography.releaseDetail`'s `history` carries dates but its values and
// deltas are ADAPTER-FORMATTED STRINGS ("74,217" / "+1,883") — parsing those
// back into numbers inside a view is exactly the shaping the renderer law puts
// in `adapters/**`, and it would be one IPC round trip per release besides.
//
// So the option stays OFFERED (it is the artifact's, and hiding it would make
// the control's contents change under the owner) and the FORM states its own
// absence, naming the model it needs. The definitions block that the artifact
// prints under the table is preserved in this template's `note`, verbatim in
// substance, so nothing that was written down is lost — CQ-U23-2.
//
// No DOM, no `await` in `render()`, no `window.api`, no wall clock, no inline
// `on*`.

import { registerWidget, budget, itemOf } from '../board.js';
import { widgetDataSnapshot } from '../handlers.js';
import { activeWorkspaceName } from '../workspace.js';
import { absentHere, unsupportedState } from '../../../components/absence.js';
import { moreLink } from '../../../components/chips.js';
import {
  registerPopKeys, popKicker, popBody, popMeta,
} from '../../../components/popover-content.js';
import { escapeHtml } from '../../../lib.js';
import { platformBrandGlyph } from '../../../components/platform.js';
import { exact, signed, dspRaw } from '../../../adapters/_shared/format.js';
import { datasetDate } from '../../../adapters/_shared/dataset-clock.js';
// The catalogue comes through the shared single-flight lane that
// `streaming-snapshot.js` owns (see this file's `load()`), NOT through a second
// direct `loadDiscographyVM` call — the lane calls that adapter itself, so the
// renderer law's "every IPC boundary lives in adapters/**" is unchanged.
import { loadCatalog } from './streaming-snapshot.js';
import { loadTrendsVM } from '../../../adapters/trends-adapter.js';
import { sameSourceSpan, withSources } from '../source-span.js';

/** Why a service is left out of a combined gain, in words. `through` = its newest reading. */
const EXCLUDED_WORDS = Object.freeze({
  'first-reading': 'no earlier reading',
  'too-recent': 'its earlier reading is under 4 days old',
  'basis-changed': 'counter restated, so no like-for-like gain',
  'unconfirmed-drop': 'latest reading is an unconfirmed drop',
  'prior-too-old': 'its earlier reading is over 21 days old',
  'rounded-counts': 'the service rounds its counts, so no weekly change',
  'not-read-recently': 'not read in the latest window',
});
export function excludedWhy(reason, through) {
  const w = EXCLUDED_WORDS[reason] || EXCLUDED_WORDS['first-reading'];
  return w + (reason === 'not-read-recently' && through ? ' (last read ' + dspRaw(String(through)) + ')' : '');
}

function ws() { return activeWorkspaceName() || 'this workspace'; }

const TO_MUSIC = { action: 'route', data: { route: 'music' } };
const TO_EXPLORE = { action: 'route', data: { route: 'explore' } };

// ── THE RANKING ────────────────────────────────────────────────────────────
//
// One shape for either scope, so the renderer never branches on scope again:
//   { id, name, logo, change, fromLabel, toLabel, fromValue, toValue, pts }

function rankReleases(data) {
  const list = (data && Array.isArray(data.releases)) ? data.releases : [];
  const rows = [];
  let skipped = 0;
  for (let i = 0; i < list.length; i += 1) {
    const r = list[i];
    if (!r) continue;
    // Nothing to subtract from is NOT a gain of zero.
    const cg = r.combinedGain && typeof r.combinedGain === 'object' ? r.combinedGain : null;
    const gv = cg && cg.gain != null ? cg.gain : r.weekAbs;
    if (gv == null || !Number.isFinite(Number(gv))) { skipped += 1; continue; }
    rows.push({
      id: String(r.id),
      name: String(r.title || 'Untitled release'),
      logo: null,
      change: Number(gv),
      combined: cg,
      // weekAnchorDate is the combined window's END day on current payloads
      // (the adapter fills it from combinedGain.toDate), so it names the EARLIER
      // reading only on a payload that carries no combinedGain.
      fromLabel: cg ? (cg.fromDate ? dspRaw(String(cg.fromDate)) : null)
        : (r.weekAnchorDate ? dspRaw(String(r.weekAnchorDate)) : null),
      toLabel: null,
      fromValue: null,
      toValue: r.total != null ? String(r.total) : null,
      pts: null,
    });
  }
  return { rows, pool: list.length, skipped, noun: 'releases', unit: 'streams' };
}

function rankAccounts(data) {
  const list = (data && Array.isArray(data.platforms)) ? data.platforms : [];
  const rows = [];
  let skipped = 0;
  let sourceSkipped = 0;
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i];
    const raw = (p && Array.isArray(p.points)) ? p.points.filter((x) => x && x.date != null) : [];
    // The adapter has already clipped these points to the requested window, so
    // "fewer than two here" is "fewer than two INSIDE THE WINDOW".
    if (raw.length < 2) { skipped += 1; continue; }
    // optimize-16 (2026-09-24) — LIKE-FOR-LIKE ONLY. A change is measured
    // between two readings from the SAME follower source (source-span.js).
    // Elias Thorne's Facebook switched og_likes → exact inside the window and
    // its +2,325 was a change of instrument, not growth. Provenance rides on
    // `followerSeries.points[].source` when the adapter delivers it; without
    // it the comparison is exactly what it was.
    const span = sameSourceSpan(withSources(raw, p.followerSeries && p.followerSeries.points));
    if (!span.ok) {
      skipped += 1;
      if (span.changed) sourceSkipped += 1;
      continue;
    }
    const pts = span.pts;
    const a = span.from;
    const b = span.to;
    rows.push({
      id: String(p.platformKey),
      // B3: the human account label the adapter built, never a raw platform key.
      name: String(p.label || ''),
      logo: p.basePlatform || p.platformKey,
      change: Number(b.value) - Number(a.value),
      fromLabel: dspRaw(String(a.date)),
      toLabel: dspRaw(String(b.date)),
      fromValue: Number(a.value),
      toValue: Number(b.value),
      pts: pts.length,
      srcChanged: span.changed,
    });
  }
  return {
    rows, pool: list.length, skipped, sourceSkipped, noun: 'accounts', unit: 'followers',
  };
}

function ranking(cfg, item, data) {
  const scope = (cfg && cfg.scope) === 'accounts' ? 'accounts' : 'releases';
  const base = scope === 'accounts' ? rankAccounts(data) : rankReleases(data);
  base.rows.sort((x, y) => (Math.abs(y.change) - Math.abs(x.change)) || (y.change - x.change));
  const cap = budget(item, { '2x2': 5, '2x1': 2, '1x1': 1 }, '2x1');
  const top = base.rows.slice(0, cap);
  const mx = top.length ? (Math.max.apply(null, top.map((r) => Math.abs(r.change))) || 1) : 1;
  for (let i = 0; i < top.length; i += 1) top[i].pct = (Math.abs(top[i].change) / mx) * 100;
  return {
    scope,
    win: String((cfg && cfg.window) || '90'),
    rows: top,
    ranked: base.rows.length,
    pool: base.pool,
    skipped: base.skipped,
    sourceSkipped: base.sourceSkipped || 0,
    noun: base.noun,
    unit: base.unit,
  };
}

// ── THE PER-ROW ⓘ ─────────────────────────────────────────────────────────
//
// "Each row's ⓘ carries its two capture values and the dates they were taken."
// It is a real door: this file registers its own key family, exactly as
// `screens/explore/families/growth.js` does, rather than emitting a `data-pop`
// nothing answers. `registerPopKeys` throws on a duplicate, so this can never
// silently take over another surface's ⓘ.
//
// The key is `mover:<iid>:<index>` and NOT the artifact's
// `mover:<scope>:<win>:<id>`: in this port a reading belongs to an INSTANCE
// (FR-7 keys every envelope by iid), so two movers cards configured differently
// hold two different rankings and a template-keyed door would open the other
// card's row. Recorded deviation D-U23-3.
/** The ⓘ sentence for one ranked row (pure; exported for tests). */
export function moverBody(m, row) {
  const move = (row.change >= 0 ? 'gained ' : 'lost ') + exact(Math.abs(row.change)) + ' ' + m.unit;
  // numbers-17 U5: the per-service breakdown behind a combined release gain,
  // each service over its OWN dates; a service left out is named WITH its real
  // reason (not read since Sep 1, counter restated, ...), never a blanket
  // "no earlier reading".
  const cg = row.combined || null;
  const bk = cg && Array.isArray(cg.breakdown)
    ? cg.breakdown.filter(Boolean).map((b) => {
      const label = String(b.label || b.platform || 'A service');
      if (b.included === false || b.gain == null || !Number.isFinite(Number(b.gain))) {
        return label + ': ' + excludedWhy(b.excludedReason, b.dataThrough);
      }
      const lo = b.spanMinDays != null ? b.spanMinDays : b.spanDays;
      const hi = b.spanMaxDays != null ? b.spanMaxDays : b.spanDays;
      const span = lo == null ? '' : ' over ' + (lo === hi ? lo : lo + '\u2013' + hi) + ' days';
      return label + ' ' + signed(Number(b.gain)) + span + (b.dataThrough ? ', through ' + dspRaw(String(b.dataThrough)) : '');
    }).join(' · ')
    : '';
  // The combined figure's own scope: services covered, the real span range and
  // the reading dates, and "N of M tracks" when a track has no reading (rule 5).
  const cov = cg && cg.coverage && Number.isInteger(cg.coverage.n)
    ? ' across ' + (cg.coverage.n === cg.coverage.of ? '' : cg.coverage.n + ' of ') + cg.coverage.of
      + (cg.coverage.of === 1 ? ' service' : ' services')
    : '';
  const sr = cg && cg.spanRange && cg.spanRange.min != null ? cg.spanRange : null;
  const spanWords = sr ? ', over ' + (sr.min === sr.max ? sr.min : sr.min + '\u2013' + sr.max) + ' days' : '';
  const dateWords = cg && cg.fromDate && cg.toDate ? ' (' + dspRaw(String(cg.fromDate)) + ' \u2192 ' + dspRaw(String(cg.toDate)) + ')' : '';
  const tr = cg && cg.tracks && Number.isInteger(cg.tracks.total) && cg.tracks.measured < cg.tracks.total
    ? ' Counted for ' + cg.tracks.measured + ' of ' + cg.tracks.total + ' tracks.' : '';
  const body = m.scope === 'accounts'
    ? row.name + ' ' + move + ' between two captures: ' + exact(row.fromValue) + ' on ' + row.fromLabel
      + ' and ' + exact(row.toValue) + ' on ' + row.toLabel + ' (' + row.pts + ' captures inside the window).'
      + (row.srcChanged
        ? ' The follower source changed inside this window, so only readings from the same source as the '
          + 'latest one are compared; the earlier readings measured something else and are left out.'
        : '')
    : (cg
      ? row.name + ' ' + move + cov + spanWords + dateWords + '.' + tr
      : row.name + ' ' + move + ' in the ' + m.win + '-day window'
        + (row.fromLabel ? ', measured against its capture on ' + row.fromLabel : '') + '.')
      + (row.toValue ? ' Its latest cumulative capture is ' + row.toValue + '.' : '')
      + (bk ? ' By service, each over its own dates: ' + bk + '.' : '');
  return body;
}

function moverPop(rest, ctx) {
  const parts = String(rest).split(':');
  if (parts.length < 2) return '';
  const idx = Number(parts[parts.length - 1]);
  const iid = parts.slice(0, parts.length - 1).join(':');
  const items = (ctx && Array.isArray(ctx.items)) ? ctx.items : [];
  const item = itemOf(items, iid);
  if (!item) return '';
  const envelope = widgetDataSnapshot()[iid];
  if (!envelope || envelope.phase !== 'ready') return '';
  const m = ranking(item.cfg, item, envelope.value);
  const row = m.rows[idx];
  if (!row) return '';

  const body = moverBody(m, row);

  return popKicker(m.scope === 'accounts' ? 'follower captures' : 'cumulative stream captures')
    + popBody(body)
    + popMeta(m.scope === 'accounts'
      ? 'Follower counts are shown at each platform’s own reporting precision, and the two captures are '
        + 'this account’s own — nothing here is compared across accounts except the length of the bar.'
      : 'Cumulative release totals are this app’s own sum across platforms, never a platform-reported '
        + 'figure, so a change is a difference of two computed sums. The dates named are CAPTURE dates, '
        + 'not release dates.');
}

registerPopKeys({ 'mover:': moverPop });

registerWidget('top-movers', {
  // 2026-09-27 optimize-16 widgets: merged into `streams`. Hidden from the
  // add gallery/dock; the code stays and migration.js pass 3 maps existing
  // placements onto `streams`.
  hidden: true,
  multi: true,

  /* B13. "Chart week" stays the STYLE's label, exactly as the director's table
     says; the board title is the noun. */
  title: 'Movers',
  tray: 'Movers',

  kicker(cfg) {
    const scope = (cfg && cfg.scope) === 'accounts' ? 'accounts' : 'releases';
    return 'by movement · ' + scope + ' · ' + String((cfg && cfg.window) || '90') + ' days';
  },

  /* RECORDED DEVIATION (L1) — D-U23-6 (see `pinned-release.js`). The artifact
     stamps the ranked entities' own capture dates (TODAY-REFINED.html:3844);
     the head builder resolves `stamp` from (cfg, item) alone and never sees the
     reading, so the stamp is the dataset date (RUL-2026-0817-08) and the
     per-row capture windows are stated in the rows themselves. */
  stamp: () => datasetDate(),

  /* The definitions, ported in substance and kept whole — including the ones
     the chart-week form would print, because that form's absence is a missing
     read model and not a decision to stop defining the words. */
  note: 'Every release or account whose OWN capture series holds at least two captures inside the window, '
    + 'ranked by the ABSOLUTE size of the change between the first and last of them. Rank is by movement, '
    + 'so a large loss outranks a small gain and the sign is printed on every row. The bar length is that '
    + 'absolute movement against the biggest one on the list; it is not a percentage and not a rate. '
    + 'An entity with fewer than two captures inside the window is left out of the ranking ENTIRELY rather '
    + 'than ranked at zero — not measured is not the same statement as did not move — and the number left '
    + 'out is stated. Release totals are this app’s own sum across platforms, not a platform-reported '
    + 'figure. Follower captures are taken at each account’s own cadence, so a 30-day window can hold as '
    + 'little as one capture. THIS IS A RANKING, NOT A CAUSE: a release being first says its captured total '
    + 'moved further than the others between two captures, and says nothing whatever about why. '
    + 'CHART WEEK, when its read model lands, is a different definition again: GAIN is the difference '
    + 'between two consecutive WEEKLY CUMULATIVE CAPTURES; RANK is the position of that gain among all '
    + 'releases with a measurable gain that week; MOVEMENT is this week’s rank against the same release’s '
    + 'rank in the previous week’s full ranking, where NEW means the release had NO measurable gain-rank '
    + 'in the previous week at all — it does not mean "newly released"; and WEEKS ON is the number of '
    + 'consecutive capture weeks in which the release sat inside the shown top N, which therefore depends '
    + 'on both that N and this window. Each row’s ⓘ carries its capture values and the dates they were taken.',

  cat: 'Catalog',
  desc: 'The biggest measured movements across your accounts or releases — or the release chart for the '
    + 'latest capture week, with movement and weeks-on.',

  sizes: ['2x1', '1x1', '2x2'],

  cfgDefault: { scope: 'releases', window: '90', style: 'ranks' },

  cfgSchema: [
    {
      key: 'scope',
      label: 'Rank',
      kind: 'choice',
      options() {
        return [
          { v: 'releases', lbl: 'Releases' },
          { v: 'accounts', lbl: 'Accounts' },
          {
            v: 'posts',
            lbl: 'Posts',
            disabled: true,
            reason: 'per-post capture series are wired, but ranking posts across metrics needs its own '
              + 'design — not yet offered',
          },
        ];
      },
    },
    {
      key: 'window',
      label: 'Window',
      kind: 'choice',
      options() { return [{ v: '30', lbl: '30 days' }, { v: '90', lbl: '90 days' }]; },
    },
    /* C3. `style` is the SIZE-GATED knob on this template. Chart week is
       releases-only and says why on its chip when the scope is accounts, rather
       than disappearing. It sits LAST in the schema so normalizeCfg has already
       settled `scope` — and therefore this option's legality — before it
       validates the stored value. */
    {
      key: 'style',
      label: 'Presentation',
      kind: 'choice',
      options(item) {
        const rel = ((item && item.cfg && item.cfg.scope) || 'releases') === 'releases';
        return [
          { v: 'ranks', lbl: 'Movement ranking' },
          {
            v: 'chart',
            lbl: 'Chart week',
            /* B12: the chart-week table is a header row plus five data rows plus
               its definition footer. That is a 2x2 form and only a 2x2 form —
               81px cannot hold a ranked table with a legend. */
            allowed(sz) { return sz === '2x2'; },
            disabled: !rel,
            reason: 'a weekly gain is the difference between two consecutive weekly cumulative captures, '
              + 'and follower captures are taken at each account’s own cadence — there is no capture week '
              + 'to rank accounts by',
          },
        ];
      },
    },
  ],

  /* THE CATALOG READ IS SHARED (perf/first-paint unit, 2026-08-31).
     This used to call `loadDiscographyVM` directly, so a default board paid for
     a SECOND full discography load beside the one `streaming-snapshot`'s lane
     had already opened for the snapshot card, the two pinned releases and the
     head-to-head. It now goes through that same single-flight lane.
     The window is carried INTO the lane rather than dropped at its door: this
     card's ranking is `weekAbs`, the gain measured over `cfg.window`, and the
     lane's unkeyed default is the read model's 7-day weekly delta. Sharing a
     window-blind memo would print a 7-day gain under a card labelled "90d".
     Keyed by (account, window), the lane collapses every consumer that asks the
     SAME question — including two movers cards on one window — while this
     card's own numbers are byte-for-byte what they were. */
  load(cfg, api) {
    const accountId = api && api.accountId;
    if (!accountId) return Promise.resolve(null);
    const win = Number((cfg && cfg.window) || 90);
    if (cfg && cfg.scope === 'accounts') {
      return loadTrendsVM(accountId, { rangeDays: win });
    }
    return loadCatalog(accountId, win);
  },

  /* B12 BUDGET — top-movers: 1 row at 1x1, 2 at 2x1, 5 at 2x2, with the
     overflow affordance at the two one-row sizes. At 2x2 the rows ARE the
     content and the exclusion footnote lives in the ⓘ, which is the 24px that
     let five honest rows fit their box. At 1x1 the name gets a LINE OF ITS OWN:
     the three-column row ellipsised long release titles, and a ranking whose
     entries cannot be read is not a ranking. */
  render(cfg, item, data) {
    const size = (item && item.size) || '2x1';

    if (cfg && cfg.style === 'chart') {
      // S1 · the missing model, named. This is a capability of this build, not
      // a fact about the workspace's captures, so it is the `unsupported` rung
      // and not the workspace-absent one.
      return unsupportedState({
        size,
        statement: 'The chart-week ranking is not available in this build.',
        explanation: 'A weekly gain is the difference between two consecutive weekly cumulative captures, '
          + 'and no read model exposes a per-release, per-capture-week gain for the whole catalogue in one '
          + 'reading. Nothing is being hidden and nothing failed: the ranking cannot be computed from what '
          + 'is exposed, and it is not approximated from something else. Switch Presentation to Movement '
          + 'ranking for the measured movements over this window.',
        stampIso: datasetDate(),
      });
    }

    const m = ranking(cfg, item, data);
    if (!m.rows.length) {
      return absentHere('measurable movement in the last ' + m.win + ' days',
        'All ' + m.pool + ' ' + m.noun + ' hold fewer than two comparable captures inside this window, so no '
        + 'change can be computed for any of them. This is a filtered window, not a set of zeroes.'
        + (m.sourceSkipped
          ? ' ' + m.sourceSkipped + ' of them changed follower source inside the window, and readings from '
            + 'different sources are never differenced.'
          : ''),
        { workspace: ws(), size, stampIso: datasetDate() });
    }

    const cls = size === '1x1' ? 'mv mv1' : size === '2x2' ? 'mv' : 'mv mvc';
    const rows = m.rows.map((r, i) => '<div class="' + cls + '">'
      + '<span class="mvr">' + escapeHtml(String(i + 1)) + '</span>'
      + '<span class="mvn">'
        + (r.logo ? platformBrandGlyph(r.logo, 12) + ' ' : '')
        + escapeHtml(r.name)
        + '<button class="whyq" type="button" data-action="pop"'
        + ' data-pop="' + escapeHtml('mover:' + item.iid + ':' + i) + '" aria-expanded="false"'
        + ' aria-label="' + escapeHtml('Capture values and dates behind the change for ' + r.name) + '">ⓘ</button>'
      + '</span>'
      + '<span class="mvv ' + (r.change > 0 ? 'up' : (r.change < 0 ? 'dn' : 'flat')) + '">'
        + escapeHtml(signed(r.change)) + '</span>'
      + (r.srcChanged ? '<span class="mvsrc">source changed</span>' : '')
      + '<span class="mvb' + (r.change < 0 ? ' neg' : '') + '" style="width:'
        + escapeHtml(r.pct.toFixed(1)) + '%"></span>'
      + '</div>').join('');

    const rest = m.ranked - m.rows.length;
    // Accounts left out because their source changed and no like-for-like pair
    // remains are COUNTED on the face, not silently dropped (optimize-16).
    const srcNote = (m.sourceSkipped && size !== '1x1')
      ? '<div class="mvsrcnote">' + escapeHtml(m.sourceSkipped + ' account' + (m.sourceSkipped === 1 ? '' : 's')
        + ' left out · source changed') + '</div>'
      : '';
    return rows + srcNote + (size === '2x2'
      ? ''
      : moreLink(rest, m.scope === 'accounts' ? TO_EXPLORE : TO_MUSIC, 'ranked'));
  },
});
