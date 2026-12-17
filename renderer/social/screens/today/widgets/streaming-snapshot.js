// screens/today/widgets/streaming-snapshot.js — U-23 · Catalog batch.
//
// PORTED FROM TODAY-REFINED.html:3121-3189 (`WIDGETS['streaming-snapshot']`),
// with the B12 BUDGET block at :3143-3152, `platTotals()` at :4603-4615 and the
// `.kpi.kc` / `.kline` / `.prow` / `.prows` CSS at :540-559 and :1150-1161.
//
// ── THE DATA IS REAL, AND IT ARRIVES THROUGH THE FR-7 SEAM ──────────────────
//
// Map §1 Data-source: `window.api.v2.discography.load()` → `{ summary,
// sourceMix, releases }`. The renderer law keeps every async/IPC boundary in
// `adapters/**`, so this template's `load()` calls the EXISTING adapter
// (`loadDiscographyVM`) and never touches `window.api` itself.
//
//   summary  `Catalog streams` → the cumulative headline + its own measured
//            delta; `Fastest this week` → the top gainer and ITS OWN spark.
//   sourceMix  per-platform totals, each one that PLATFORM'S own captured
//            release totals summed across this artist's catalogue
//            (discography-read-model.js `sourceMixTotals`) — which is exactly
//            what the artifact's `platTotals()` computed.
//
// numbers-17 U5 (owner ruling 2026-10-12): the headline is the COMBINED
// cumulative total across services and its change is the COMBINED gain (each
// service over its own dates, added by the read model: the summary card's
// `combinedGain`), with the per-platform rows beside it as the breakdown. When
// the card carries `combinedGain` the chip states its coverage and span range
// ("+3,210 across 4 of 5 services, over 7–9 days"), never "this week" unless
// every span is the window. This card is hidden (migrated onto `streams`); the
// live surface for the same figures is widgets/streams.js.
//
// ── THE CATALOG LANE, AND WHY IT LIVES IN THIS FILE ─────────────────────────
//
// Four of this batch's five templates need the same catalogue: this one for its
// KPI and platform rows, `pinned-release` and `head-to-head` for their release
// PICKERS (a cfg knob's `options()` is SYNCHRONOUS — the seam feeds `render()`,
// not the sheet), and `top-movers` for its ranking pool. One memo, exported from
// the template that owns the catalogue headline, is the same convention
// `latest-posts.js` established for the posts lane and `movement.js` consumes —
// reused rather than a second one invented, and it collapses four board reads
// into one IPC call.
//
// THE MEMO IS KEYED BY ACCOUNT ID, always. A cached catalogue answered for
// another artist is the cross-workspace leak the workspace ruling exists to
// close, so `catalogReleases()` refuses to answer at all unless the memo's
// account is the ACTIVE workspace.
//
// RECORDED DEVIATION (L1) — D-U23-1. The artifact's delta chip is hard-labelled
// `+N · 90d`. The read model's catalog delta is its OWN window (the weekly
// delta by default) and the adapter formats the span into the string it
// returns; re-labelling that number "90d" would be a false claim about the
// window it was measured over — the exact thing H-3/L2 forbid. So the chip
// prints the reading's own delta, span included, and the note states the
// method. The number is real either way; only the label stopped being a guess.
//
// No DOM, no `await` in `render()`, no `window.api`, no wall clock, no inline
// `on*`.

import { registerWidget } from '../board.js';
import { activeWorkspaceName, activeWorkspaceId } from '../workspace.js';
import { absentHere } from '../../../components/absence.js';
import { moreLink } from '../../../components/chips.js';
import { sparkArea } from '../../../components/charts-svg.js';
import { withEndpoint } from '../spark-end.js';
import { platformBrandGlyph } from '../../../components/platform.js';
import { escapeHtml } from '../../../lib.js';
import { datasetDate } from '../../../adapters/_shared/dataset-clock.js';
import { loadDiscographyVM } from '../../../adapters/discography-adapter.js';

function ws() { return activeWorkspaceName() || 'this workspace'; }

const TO_MUSIC = { action: 'route', data: { route: 'music' } };

// ── THE SHARED CATALOG LANE ────────────────────────────────────────────────

// ── THE LANE IS KEYED BY ACCOUNT **AND WINDOW** ─────────────────────────────
//
// It used to hold exactly one promise per account, which was right while every
// consumer asked the catalogue the SAME question. `top-movers` does not: it
// ranks releases by `weekAbs`, the gain measured over its own configured
// window (30 or 90 days, defaulting to 90), and the read model computes
// `weekAbs` FROM `windowDays` (`discography-read-model.js` — `windowMs` feeds
// `_safeWeeklyDelta`, whose result becomes each row's `weekAbs`). The lane's
// unkeyed default is the read model's own 7-day weekly delta.
//
// So `top-movers` reading through a window-blind memo would print a SEVEN-day
// gain under a card that labels itself "90d" — a false claim about the window a
// number was measured over, which is exactly the deviation this file's own
// D-U23-1 note refused to make for the delta chip. The memo is therefore keyed
// by the question, not just by the artist: consumers asking the same question
// share one read, consumers asking different questions each get an honest one.
//
// `CATALOG.vm` stays the DEFAULT lane's reading, because the picker helpers
// below (`catalogReleases`/`catalogRelease`/`catalogReleaseTitle`) want release
// IDENTITY — titles and ids, which no window can change — and every one of
// their callers already reads the default lane.
const CATALOG = { accountId: null, promise: null, vm: null, lanes: new Map() };

/** The memo key for one question. `null`/absent window = the lane's default. */
function laneKey(windowDays) {
  return (windowDays === null || windowDays === undefined) ? '' : String(windowDays);
}

/**
 * loadCatalog(accountId, windowDays) → Promise<discography VM | null>,
 * single-flight per (account, window). Every template in this batch that needs
 * the catalogue goes through here, so a board holding a snapshot card, two
 * pinned releases and a head-to-head — all four asking the default question —
 * pays for ONE read rather than four, and two movers cards on the same window
 * pay for one rather than two.
 *
 * A rejection clears that lane so the next mutation retries rather than caching
 * a failure for the life of the screen; the FR-7 envelope has already turned
 * that rejection into the card's own typed error by then.
 *
 * THE MEMO IS KEYED BY ACCOUNT ID, always. A cached catalogue answered for
 * another artist is the cross-workspace leak the workspace ruling exists to
 * close, so a different account drops every lane before opening a new one.
 */
export function loadCatalog(accountId, windowDays) {
  if (!accountId) return Promise.resolve(null);
  if (CATALOG.accountId !== accountId) {
    CATALOG.accountId = accountId;
    CATALOG.vm = null;
    CATALOG.promise = null;
    CATALOG.lanes = new Map();
  }
  const key = laneKey(windowDays);
  const held = CATALOG.lanes.get(key);
  if (held) return held;

  const isDefaultLane = key === '';
  const opts = isDefaultLane ? undefined : { windowDays: Number(windowDays) };
  const flight = Promise.resolve()
    .then(() => (opts ? loadDiscographyVM(accountId, opts) : loadDiscographyVM(accountId)))
    .then((vm) => {
      if (CATALOG.accountId !== accountId) return vm || null;
      // Only the default lane feeds the identity helpers — see the block note.
      if (isDefaultLane) CATALOG.vm = vm || null;
      return vm || null;
    })
    .catch((err) => {
      if (CATALOG.accountId === accountId) {
        CATALOG.lanes.delete(key);
        if (isDefaultLane) { CATALOG.vm = null; CATALOG.promise = null; }
      }
      throw err;
    });

  CATALOG.lanes.set(key, flight);
  if (isDefaultLane) CATALOG.promise = flight;
  return flight;
}

/**
 * catalogReleases() → `[{ id, title }]` for the ACTIVE workspace, or `[]`.
 *
 * `[]` means "this board has not read a catalogue for the artist you are
 * looking at" and it is deliberately indistinguishable from "the artist has no
 * releases" AT THIS FUNCTION — the callers say which, because only they know
 * whether their own read has landed. What it will never do is answer with
 * another artist's releases.
 */
export function catalogReleases() {
  const active = activeWorkspaceId();
  if (!active || CATALOG.accountId !== active || !CATALOG.vm) return [];
  const list = Array.isArray(CATALOG.vm.releases) ? CATALOG.vm.releases : [];
  return list
    .filter((r) => r && r.id != null)
    .map((r) => ({ id: String(r.id), title: String(r.title || 'Untitled release') }));
}

/**
 * catalogRelease(id) → the mapped release row for the ACTIVE workspace, or
 * `null`. Same workspace gate as `catalogReleases()`, for the same reason.
 */
export function catalogRelease(id) {
  if (id == null) return null;
  const active = activeWorkspaceId();
  if (!active || CATALOG.accountId !== active || !CATALOG.vm) return null;
  const list = Array.isArray(CATALOG.vm.releases) ? CATALOG.vm.releases : [];
  return list.filter((r) => r && String(r.id) === String(id))[0] || null;
}

/** catalogReleaseTitle(id) → the release's own name, or `''` when unknown. */
export function catalogReleaseTitle(id) {
  if (id == null) return '';
  const hit = catalogReleases().filter((r) => r.id === String(id))[0];
  return hit ? hit.title : '';
}

/** Test seam: drop the memo (a workspace switch does this by re-keying). */
export function resetCatalogLaneForTest() {
  CATALOG.accountId = null; CATALOG.promise = null; CATALOG.vm = null;
  CATALOG.lanes = new Map();
}

// ── READING THE VM ─────────────────────────────────────────────────────────

function summaryCard(vm, label) {
  const list = (vm && Array.isArray(vm.summary)) ? vm.summary : [];
  // The fastest card's label is worded from its own spans ("Fastest this week"
  // only when every span is the window, else "Fastest gainer · over 7–15
  // days"), so it is matched by its stem, not the whole string.
  const stem = label === 'fastest this week' ? 'fastest' : null;
  return list.filter((c) => {
    const l = String(c.label || '').trim().toLowerCase();
    return stem ? l.indexOf(stem) === 0 : l === label;
  })[0] || null;
}

function platformRows(vm) {
  const mix = (vm && Array.isArray(vm.sourceMix)) ? vm.sourceMix : [];
  return mix
    .filter((m) => m && Number.isFinite(Number(m.total)))
    .slice()
    .sort((a, b) => Number(b.total) - Number(a.total));
}

/**
 * releaseTitleIn(vm, id) → the release's own name as held on THIS reading, or
 * `''` when the identity is absent or names nothing in the catalogue.
 *
 * FIX (U-23 verify finding 1). The `Fastest this week` summary card carries NO
 * `title` field — `mapSummaryCard` (`adapters/discography-adapter.js:48-78`)
 * folds the name INTO the formatted `value` ("<title> · +N") and hands the
 * identity out separately on `releaseId`. Reading `card.title` therefore always
 * came back undefined, which silently disabled the 2x2's spark and printed a
 * "no release has two captures to difference" line over a catalogue that did.
 * The name is resolved from the identity against the same VM's `releases` rows
 * — the reading in hand, never the memo, so the answer cannot outlive the read
 * it came from.
 */
function releaseTitleIn(vm, id) {
  if (id == null) return '';
  const list = (vm && Array.isArray(vm.releases)) ? vm.releases : [];
  const hit = list.filter((r) => r && String(r.id) === String(id))[0];
  return hit && hit.title ? String(hit.title) : '';
}

/**
 * splitGainer(rawValue, title) → `{ name, figure }` for the 2x2 spark label.
 * The artifact's `.sv` slot holds the GAIN alone (`TODAY-REFINED.html:5182`)
 * beside the name in `.sn`; printing the adapter's composite string in both
 * would say the title twice.
 *
 * FIX (W1b verdict #2). The composite the adapter builds for `Fastest this
 * week` is `${title} · ${signed(value)}` (`adapters/discography-adapter.js:53`)
 * and it is built from `c.title`, which the read model carries INDEPENDENTLY of
 * `c.releaseId`. The previous form only stripped the prefix when the id-based
 * lookup resolved, so a card with a title but a null/unmatched `releaseId`
 * printed "Title · +N" into `.sv` while `.sn` said the name was not carried —
 * the surface contradicting itself over a name it was holding all along.
 * The composite's own leading segment is therefore accepted as the name when
 * the id lookup cannot answer: it is the same datum by a second path, not a
 * synthesised one. Only when NEITHER path yields a name does `.sn` say so.
 *
 * The split is taken at the LAST ' · ' so a release title that itself contains
 * the separator keeps its whole name.
 */
function splitGainer(rawValue, title) {
  const raw = String(rawValue || '');
  const prefix = title ? title + ' · ' : '';
  if (prefix && raw.indexOf(prefix) === 0) {
    return { name: title, figure: raw.slice(prefix.length) };
  }
  const at = raw.lastIndexOf(' · ');
  if (at > 0) return { name: title || raw.slice(0, at), figure: raw.slice(at + 3) };
  return { name: title, figure: raw };
}

/**
 * chipTone(formatted) → 'flat' | 'dn' | 'up'.
 *
 * FIX (W1b verdict #1). The adapter's `deltaTone` is a two-way split
 * (`Number(c.delta) < 0 ? 'neg' : 'pos'`, `adapters/discography-adapter.js:73`),
 * so a MEASURED ZERO — a week that was captured and did not move — arrived as
 * `'pos'` and rendered in the gain tone, colouring a flat week green. Flat is
 * its own state in the artifact (`TODAY-REFINED.html:5007`:
 * `c > 0 ? 'up' : c < 0 ? 'dn' : 'flat'`) and this batch's CSS already declares
 * `.kd.flat` (`22-today-w3.css:89`). Same defect, same remedy as the sibling
 * `pinned-release.js` `deltaTone()`; the tone is read off the formatted string
 * because that is the only carrier the card exposes.
 *
 * The catalog chip's string is a SENTENCE, not a bare number — `+0 this week
 * (+0.0%)` — so the leading signed token is the part matched, not the whole
 * string. `.kd.flat` is NOT `.kd.none`: none means "no prior capture to
 * difference" (unmeasured), flat means "measured, and it did not move".
 */
function chipTone(formatted) {
  const m = String(formatted == null ? '' : formatted).trim().match(/^([+\-−]?)([\d.,]+)/);
  if (!m) return 'up';
  if (/^0(?:[.,]0+)?$/.test(m[2])) return 'flat';
  return (m[1] === '−' || m[1] === '-') ? 'dn' : 'up';
}

/** "across 4 of 5 services, over 7–9 days" from a combinedGain object, or ''. */
function combinedWords(cg) {
  if (!cg || typeof cg !== 'object') return '';
  const cov = cg.coverage;
  const n = cov && Number.isInteger(cov.n) ? cov.n : null;
  const of = cov && Number.isInteger(cov.of) ? cov.of : n;
  const svc = n == null ? '' : (n === of ? 'across ' + of + (of === 1 ? ' service' : ' services')
    : 'across ' + n + ' of ' + of + ' services');
  const r = cg.spanRange;
  const span = r && Number.isFinite(r.min)
    ? 'over ' + (r.min === r.max ? r.min + (r.min === 1 ? ' day' : ' days') : r.min + '\u2013' + r.max + ' days') : '';
  return [svc, span].filter(Boolean).join(', ');
}

function chipHTML(card) {
  const cg = card && card.combinedGain && typeof card.combinedGain === 'object' ? card.combinedGain : null;
  if (cg && cg.gain != null && Number.isFinite(Number(cg.gain))) {
    const g = Number(cg.gain);
    const words = combinedWords(cg);
    // YouTube Music's counter is display-rounded: any gain that includes it is approximate.
    const apx = Array.isArray(cg.includedPlatforms) && cg.includedPlatforms.some((x) => /^youtubemusic/.test(String(x)))
      ? '\u2248\u2009' : '';
    const txt = apx + (g > 0 ? '+' : g < 0 ? '\u2212' : '') + Math.abs(g).toLocaleString('en-US') + ' streams gained'
      + (words ? ' ' + words : '');
    return '<span class="kd ' + (g > 0 ? 'up' : g < 0 ? 'dn' : 'flat') + '">' + escapeHtml(txt) + '</span>';
  }
  if (!card || !card.delta) {
    // One capture, or a catalogue with no prior anchor: NOT a zero. A zero
    // delta means "measured, and it did not move", which is a different fact.
    return '<span class="kd none">no prior capture to difference — no change measurable</span>';
  }
  const tone = chipTone(card.delta);
  return '<span class="kd ' + tone + '">' + escapeHtml(String(card.delta)) + '</span>';
}

registerWidget('streaming-snapshot', {
  // 2026-09-27 optimize-16 widgets: merged into `streams`. Hidden from the
  // add gallery/dock; the code stays and migration.js pass 3 maps existing
  // placements onto `streams`.
  hidden: true,
  title: 'Streams',
  tray: 'Streams',

  // A3: the kicker is off the face and lives in the stamp's ⓘ. It states the
  // SCOPE of the number, which is true of every reading this card can hold —
  // it never counts anything, because a count would need the reading.
  kicker: 'cumulative across all tracked releases · every platform this app holds',

  stamp: () => datasetDate(),

  /* The note is the METHOD, and it is a rule rather than an enumeration: the
     head builder resolves `note` from (cfg, item) alone, so a note that listed
     this workspace's platform figures would be inventing them. Every sentence
     below is true of the reading whatever it turns out to be. */
  note: 'Cumulative is the SUM OF THIS ARTIST’S RELEASE TOTALS at their latest captures, not a '
    + 'platform-reported figure — no platform publishes it and it is computed here. The change beside '
    + 'it is the difference between two captures over the read model’s own window, which is named in '
    + 'the chip; it is a measured difference and never a rate or a projection. '
    + 'THE PER-PLATFORM ROWS ARE NOT A SPLIT OF THE HEADLINE. Each one adds up that ONE PLATFORM’S own '
    + 'captured release totals across this artist’s catalogue. The platforms are never added to each '
    + 'other on this card, the capture dates behind them differ, and no platform publishes any of '
    + 'these figures — every one is computed here.',

  cat: 'Catalog',
  desc: 'Cumulative catalog total, its measured change, and the top gainer’s own capture series.',
  sizes: ['2x1', '1x1', '2x2'],

  // FR-7: the catalogue read. `api` carries scope only — the adapter is the
  // bridge, exactly as the seam's contract requires.
  load(cfg, api) { return loadCatalog(api && api.accountId); },

  /* B12 BUDGET — streaming-snapshot.
       1x1 : value · delta chip
       2x1 : compact KPI — value and delta on ONE line
       2x2 : KPI · spark · 2 PER-PLATFORM ROWS + `+N`
     The platform rows are the addition that makes 2x2 earn its box: before this
     pass 2x2 and 2x1 rendered byte-for-byte identically. Each row is one
     platform's own sum across this artist's releases — never a cross-platform
     total, and the ⓘ names the differing capture dates behind each one. */
  render(cfg, item, data) {
    const size = (item && item.size) || '2x1';
    const streams = summaryCard(data, 'catalog streams');
    const value = streams && streams.value != null ? String(streams.value) : '';

    if (!data || !streams || !value || value === '—' || value === '0') {
      return absentHere('catalog capture series',
        'The snapshot is the sum of this artist’s release totals at their latest captures, so it needs at '
        + 'least one captured release total to exist.',
        { workspace: ws(), size, stampIso: datasetDate() });
    }

    const chip = chipHTML(streams);
    if (size === '1x1') {
      return '<div class="kpi kc"><div class="kv">' + escapeHtml(value) + '</div>' + chip + '</div>';
    }

    // RECORDED DEVIATION (L1) — D-U23-5. The artifact's 2x1 under-line is the
    // capture SPAN plus the count: `dsp(c.from) → dsp(c.asOf) · N releases`
    // (TODAY-REFINED.html:5167). The discography VM's list summary carries no
    // per-card `from`/`asOf` (see `_deltaSpanSuffix`, which falls back to "this
    // week" precisely because the anchor/latest fields are absent on these
    // cards), so a printed span would be two invented dates. The count is
    // ported; the span is dropped rather than guessed, and the window that IS
    // held is stated inside the delta chip's own suffix.
    const releases = summaryCard(data, 'releases');
    const relLine = (releases && releases.value != null && releases.value !== '—')
      ? escapeHtml(String(releases.value)) + ' tracked releases'
      : 'release count not read';

    if (size === '2x1') {
      return '<div class="kpi kc">'
        + '<div class="kl">cumulative, all tracked releases</div>'
        + '<div class="kline"><div class="kv">' + escapeHtml(value) + '</div>' + chip + '</div>'
        + '<div class="kdn">' + relLine + '</div>'
        + '</div>';
    }

    // 2x2 — the size that has to earn its box: KPI, the top gainer's own
    // series, and TWO per-platform rows with the overflow affordance.
    const pl = platformRows(data);
    const shown = pl.slice(0, 2);
    const rest = pl.length - shown.length;
    const rows = shown.map((p) => '<div class="prow">'
      // B3: the human platform NAME, never the raw key. The mark's job in this
      // row is the column, not the word — the name is printed beside it.
      + '<span class="prg">' + platformBrandGlyph(p.platformKey, 15) + '</span>'
      + '<span class="prn">' + escapeHtml(String(p.name || '')) + '</span>'
      + '<span class="prvv">' + escapeHtml(Number(p.total).toLocaleString('en-US')) + '</span>'
      + '</div>').join('');
    const rowsBlock = shown.length
      ? '<div class="prows">' + rows + '</div>' + moreLink(rest, TO_MUSIC, 'platforms')
      : '<div class="prows"><div class="kdn">'
        + 'No per-platform split is held for this catalogue, so none is drawn.'
        + '</div></div>';

    // The top gainer and its OWN series. `Fastest this week` carries a null
    // value when nothing in the catalogue has a measurable gain — a filtered
    // window, not a zero, and it says so instead of drawing a flat line.
    const fastest = summaryCard(data, 'fastest this week');
    const series = (fastest && Array.isArray(fastest.spark)) ? fastest.spark : [];
    // B12 minimum-data: the spark refuses under two points (U-13's own rule),
    // and a two-point line is not a series worth a 2x2's top strip either.
    const svg = series.length >= 3
      ? withEndpoint(sparkArea(series, 220, 38, { pad: 3, color: 'var(--chart-1)' }))
      : '';
    const gainerTitle = fastest ? releaseTitleIn(data, fastest.releaseId) : '';
    const gainerRaw = (fastest && fastest.value != null) ? String(fastest.value) : '';
    // A `Fastest this week` card whose value is the em-dash placeholder is the
    // read model saying it found no measurable gainer — the same fact as no card.
    const haveGainer = !!(fastest && gainerRaw && gainerRaw !== '—');
    const gainer = splitGainer(gainerRaw, gainerTitle);
    const figure = gainer.figure;

    let sparkBlock;
    if (svg) {
      // The series exists, so it is drawn. Each label is stated only if it is
      // held: a series whose release name did not resolve says so rather than
      // suppressing the whole block (which is what the old `svg && title` gate
      // did) and rather than labelling the line with a guess.
      sparkBlock = '<div class="sparkwrap"><div class="sl">'
        + (gainer.name
          ? '<span class="sn">' + escapeHtml(gainer.name) + '</span>'
          : '<span class="sn">top gainer’s name not carried on this reading</span>')
        + (figure ? '<span class="sv">' + escapeHtml(figure) + '</span>' : '')
        + '</div>' + svg + '</div>';
    } else {
      sparkBlock = '<div class="sparkwrap"><div class="kdn">'
        + (haveGainer
          ? 'Fewer than three captures behind the top gainer, so no series is drawn.'
          : 'No release in this catalogue has two captures to difference, so there is no top gainer to draw.')
        + '</div></div>';
    }

    return '<div class="kpi kc">'
      + '<div class="kl">cumulative, all tracked releases</div>'
      + '<div class="kv">' + escapeHtml(value) + '</div>' + chip
      + '</div>'
      + sparkBlock
      + rowsBlock;
  },
});
