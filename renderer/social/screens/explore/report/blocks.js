// screens/explore/report/blocks.js — S9 · U10, THE DOCUMENT'S BLOCK VOCABULARY.
//
// Pure HTML-string rendering. One function per `kind` the compose engine emits
// (electron/v2/report/sections/*.js), plus the shared print primitives they
// compose from. No `window.api`, no DOM, no await, no wall clock.
//
// ═══════════════════════════════════════════════════════════════════════════
// A BLOCK IS ATOMIC (§2.5b). `renderBlock` emits ONE `.rpt-block` element
// carrying the block's title, its body, its caption AND its provenance line.
// They are one element because they are one claim: a chart whose provenance
// line was left on the previous page is a chart making an unsourced assertion.
// The engine already encodes this in the data (caption/provenance are FIELDS of
// the block, not siblings in the array) — this file keeps the DOM agreeing with
// the data rather than re-deciding it.
//
// EVERY EXTERNAL VALUE IS ESCAPED. Section labels, block titles, captions,
// provenance lines, release titles, post captions, curator names, place names,
// comment text, saved-question names and — the one the IPC audit called out —
// `SectionVM.params`, which carries ANALYST-SUPPLIED text, all reach this file
// from the database and all go through `escapeHtml`, in text and in attributes
// alike. There is no interpolation in this file that skips it.
//
// NULL IS NEVER ZERO. `dash()` is the single place a missing value becomes a
// printed em dash, and every renderer routes through it. A release with no
// capture prints a dash; a release with a captured zero prints 0. Collapsing
// the two would let a reader conclude a service was measured and found empty
// when nobody looked — the defect E-8 exists to keep out of exports.
//
// AN UNKNOWN KIND IS A STATED FACT, NOT A BLANK. A composition saved by a newer
// build can carry a block kind this build has no renderer for. It prints a
// typed note naming what could not be drawn, so the document never has a silent
// hole where a chart was — the same posture the engine takes for an unknown
// SECTION id.
// ═══════════════════════════════════════════════════════════════════════════

import {
  escapeHtml, formatFullNumber, formatCompactNumber, getPlatformMeta, platformAccountLabel,
} from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { isRoundedService } from '../../../adapters/_shared/platform-registry.js';

// ── Print primitives ─────────────────────────────────────────────────────────

/** The ONE place a missing value becomes a dash. Zero is a value and survives. */
// 2026-09-24 optimize-16 (item 53): table cells print the owner-language
// service name ("YouTube Music"), never the raw key (`youtubemusic`). A
// Service column folds compound keys to the service; a Connection column
// keeps `instagram_2` distinct ("Instagram · 2").
function svc(v) {
  if (v == null || v === '') return dash(v);
  return dash(getPlatformMeta(String(v)).name);
}
function conn(v) {
  if (v == null || v === '') return dash(v);
  return dash(platformAccountLabel({ platformKey: String(v) }));
}

export function dash(v) {
  if (v == null || v === '') return '<span class="rpt-dash" aria-label="no capture">—</span>';
  if (typeof v === 'number' && !Number.isFinite(v)) return '<span class="rpt-dash" aria-label="no capture">—</span>';
  return escapeHtml(String(v));
}

/** A count or a total. Null stays a dash; 0 prints as 0. */
export function num(v, { compact = false } = {}) {
  if (!isMeasured(v)) return dash(null);
  const n = Number(v);
  return escapeHtml(compact ? formatCompactNumber(n) : formatFullNumber(n));
}

/**
 * isMeasured(v) — THE ONE null-vs-zero test in this file.
 *
 * `Number(null)` is 0 and `Number('')` is 0, so a bare
 * `Number.isFinite(Number(v))` reports a MISSING capture as a measured zero —
 * exactly the collapse E-8 forbids, and exactly the defect the fixture matrix
 * caught here: a gap in a series was being drawn as a dip to zero, and a null
 * bar was drawing a fill. Every numeric path routes through this instead.
 */
export function isMeasured(v) {
  if (v == null || v === '') return false;
  if (typeof v === 'boolean') return false;
  return Number.isFinite(Number(v));
}

/** A signed percentage. Null stays a dash — "no movement measured" is not 0%. */
export function pct(v) {
  if (!isMeasured(v)) return dash(null);
  return escapeHtml(fmtPct(Number(v), { signed: true }));
}

/**
 * sharePct(v) — an UNSIGNED share, v being a 0..1 fraction (e.g. `likedShare`
 * from comment-intel-read-model.js, already `withLikes / likesMeasured`).
 * Printed as "42%", never "+42%" — a share is not a change and gets no sign.
 * Null stays a dash: a share whose denominator was never measured is not 0%
 * (comment-intel-read-model.js's own distinction between `likesMeasured: 0`
 * and a genuinely-zero `withLikes`).
 */
export function sharePct(v) {
  if (!isMeasured(v)) return dash(null);
  return escapeHtml(String(Math.round(Number(v) * 1000) / 10) + '%');
}

/** A bare ISO date, printed as its date half. */
export function isoDate(v) {
  if (!v) return dash(null);
  return escapeHtml(String(v).slice(0, 10));
}

/**
 * ROWS_PER_PAGE — the row budget a fact table may spend on ONE printed page.
 *
 * S9 final-QA P3-5. THE PAGE MODEL ALREADY ALLOTS SPACE AND THE TABLES WERE
 * IGNORING IT. `paginate()` (derive.js) gives a `unit:'full'` section a whole
 * A4 page and a `unit:'half'` section half of one — that is the whole slot
 * model, and `paginationFaults()` enforces it. But the model reasons in SLOTS,
 * never in millimetres, so nothing stopped a section from printing more rows
 * than its page could hold. The geography table did exactly that: `_geoRows`
 * flattened every platform × scope × entry with no cap at all, and one
 * `.rpt-page` grew to roughly twenty times the height of a page. Nine sheets
 * were rendered and the reader saw one endless scroll, because a "page" that
 * is 20 pages tall does not read as a page.
 *
 * The budget is derived from the page, not guessed: 297mm of sheet less 36mm
 * of vertical margin is 261mm of column, a section opener and a table head
 * take roughly 70mm of it, and a row at the body rung is about 7.4mm. That is
 * ~26 rows; 24 is the budget, so a section that also carries a sentence or a
 * chart above its table still lands on its own sheet.
 *
 * A table that exceeds it is TRUNCATED AND SAYS SO — never silently cut. The
 * remainder line names how many rows were not printed, which is the same
 * Top-N-with-a-stated-remainder idiom `_commentList` and `_aggregateStrip`
 * already use, applied at the ONE place every table passes through so the next
 * one is bounded without its author having to remember.
 */
export const ROWS_PER_PAGE = 24;

/**
 * factTable(columns, rows, opts) — the document's ONE table treatment.
 *
 * `columns` = [{ key, label, align?, render? }]. A column with no `render`
 * prints its cell through `dash`, so an absent field is a dash rather than the
 * string "undefined". Column LABELS are supplied by the caller in owner
 * language and are never derived from field names (E-7's ban on engineering
 * vocabulary is a surface ban, and a printed report is a surface).
 *
 * `opts.limit` overrides ROWS_PER_PAGE for a table whose section is allotted
 * less than a full page; `opts.noun` is the plural owner-language word for what
 * a row IS ("places", "songs"), used in the remainder line.
 */
export function factTable(columns, rows, opts) {
  const cols = Array.isArray(columns) ? columns : [];
  const all = Array.isArray(rows) ? rows : [];
  if (!cols.length || !all.length) return '';
  const limit = (opts && Number.isFinite(opts.limit) && opts.limit > 0)
    ? Math.floor(opts.limit) : ROWS_PER_PAGE;
  const list = all.slice(0, limit);
  const dropped = all.length - list.length;
  const noun = (opts && opts.noun) || 'rows';
  const head = cols
    .map((c) => '<th scope="col" class="rpt-th'
      + (c.align === 'end' ? ' rpt-end' : '') + '">' + escapeHtml(c.label) + '</th>')
    .join('');
  const body = list.map((row) => '<tr>' + cols.map((c) => {
    const raw = row ? row[c.key] : null;
    const cell = typeof c.render === 'function' ? c.render(raw, row) : dash(raw);
    return '<td class="rpt-td' + (c.align === 'end' ? ' rpt-end' : '') + '">' + cell + '</td>';
  }).join('') + '</tr>').join('');
  // The remainder is a FACT, printed. A reader who is told "24 of 52" knows the
  // table is a ranking and can go and read the rest; a reader shown 24 rows
  // with no note has been told, silently, that there are 24.
  const more = dropped > 0
    ? printNote('The ' + limit + ' largest are printed. '
      + dropped + ' further ' + noun + ' are held back so this section prints on '
      + 'one page; they are in the data, not lost.')
    : '';
  return '<div class="rpt-tablewrap"><table class="rpt-table">'
    + '<thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>'
    + more;
}

/** A label/value pair strip. Values already escaped by the caller's formatter. */
export function factPairs(pairs) {
  const list = (Array.isArray(pairs) ? pairs : []).filter(Boolean);
  if (!list.length) return '';
  return '<dl class="rpt-pairs">' + list.map((p) => '<div class="rpt-pair">'
    + '<dt class="rpt-pair-k">' + escapeHtml(p.label) + '</dt>'
    + '<dd class="rpt-pair-v">' + (p.html || dash(null)) + '</dd>'
    + '</div>').join('') + '</dl>';
}

/** A stated fact the document could not draw. Never a blank space. */
export function printNote(why) {
  return '<p class="rpt-note">' + escapeHtml(String(why || 'Nothing was captured for this.')) + '</p>';
}

// ── The print chart ──────────────────────────────────────────────────────────
//
// ONE CHART TREATMENT (§2.5b): ink on paper, the accent as the single emphasis
// hue, greys for context series. Series colour is carried by a CLASS
// (`.rpt-s0` … `.rpt-s5`), never a presentation attribute and never an inline
// literal, so the palette is re-derived for paper by the stylesheet instead of
// a dark-theme chart being inverted into a screenshot.
//
// A GAP IS DRAWN AS A GAP. Points are split into contiguous runs on a missing
// value and each run is its own polyline, so a period with no capture leaves a
// break in the line rather than a straight segment implying measurement that
// never happened.

const CHART_W = 640;
const CHART_H = 180;
// Exported (S9 follow-up, the pagination-model fix): derive.js's per-block
// slot-weight table needs the same cap `printLineChart` draws to, so a chart
// block's weight and its actual drawn panel count can never drift apart. One
// constant, two readers, instead of a second "6" someone forgets to update.
export const SERIES_CLASSES = 6;

function _runs(points) {
  const runs = [];
  let cur = [];
  for (const p of (Array.isArray(points) ? points : [])) {
    const v = (p && isMeasured(p.value)) ? Number(p.value) : null;
    if (v == null) {
      if (cur.length) runs.push(cur);
      cur = [];
      continue;
    }
    cur.push({ date: (p && p.date) || '', value: v });
  }
  if (cur.length) runs.push(cur);
  return runs;
}

/**
 * printLineChart(series) — inline SVG, one path family per series.
 *
 * `series` = [{ label, points: [{ date, value }] }]. EACH SERIES IS DRAWN ON
 * ITS OWN SCALE and labelled with its own range, because nothing in this app
 * blends two services onto one axis (H-10 / I-4). A single shared axis here
 * would be the renderer inventing a comparison the read models refuse to make.
 */
export function printLineChart(series) {
  const list = (Array.isArray(series) ? series : [])
    .map((s) => ({ label: (s && s.label) || '', runs: _runs(s && s.points), points: (s && s.points) || [] }))
    .filter((s) => s.runs.length);
  if (!list.length) return printNote('No captured points, so no line is drawn.');

  const panels = list.slice(0, SERIES_CLASSES).map((s, i) => {
    const flat = s.runs.flat();
    const values = flat.map((p) => p.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const n = flat.length;
    const xOf = (idx) => (n <= 1 ? CHART_W / 2 : (idx / (n - 1)) * CHART_W);
    let idx = 0;
    const paths = s.runs.map((run) => {
      const pts = run.map((p) => {
        const x = xOf(idx);
        idx += 1;
        const y = CHART_H - ((p.value - min) / span) * CHART_H;
        return Math.round(x) + ',' + Math.round(y);
      }).join(' ');
      // A single measured point cannot be a line. It prints as a mark so the
      // document does not imply a trend from one capture.
      if (run.length === 1) {
        const [x, y] = pts.split(',');
        return '<circle class="rpt-dot rpt-s' + i + '" cx="' + escapeHtml(x)
          + '" cy="' + escapeHtml(y) + '" r="3" />';
      }
      return '<polyline class="rpt-line rpt-s' + i + '" points="' + escapeHtml(pts) + '" />';
    }).join('');
    const gaps = s.runs.length > 1
      ? '<p class="rpt-chart-gap">Breaks in the line are periods with no capture.</p>' : '';
    return '<figure class="rpt-chart">'
      + '<figcaption class="rpt-chart-label"><span class="rpt-swatch rpt-s' + i + '" aria-hidden="true"></span>'
      + escapeHtml(s.label || 'Series') + '</figcaption>'
      + '<svg class="rpt-chart-svg" viewBox="0 0 ' + CHART_W + ' ' + CHART_H + '"'
      + ' preserveAspectRatio="none" role="img"'
      + ' aria-label="' + escapeHtml((s.label || 'Series') + ', ' + flat.length + ' captured points') + '">'
      + paths + '</svg>'
      + '<p class="rpt-chart-scale">'
      + escapeHtml(formatCompactNumber(min)) + ' to ' + escapeHtml(formatCompactNumber(max))
      + ' · ' + escapeHtml(String(flat.length)) + ' captured points</p>'
      + gaps
      + '</figure>';
  }).join('');

  const capped = list.length > SERIES_CLASSES
    ? '<p class="rpt-chart-gap">'
      + escapeHtml(String(SERIES_CLASSES) + ' of ' + list.length)
      + ' series are drawn; the rest are in the app.</p>'
    : '';
  // 2026-09-27 optimize-16 W2 integration (u28): more than three panels sit
  // two to a row, so a six-service block fits ONE Letter sheet (it printed
  // ~1,170px tall in one column and spilled a physical page the picker's
  // count never saw). derive.js's chartPanelRows() weighs the same grid.
  const grid = Math.min(list.length, SERIES_CLASSES) > CHART_GRID_AFTER ? ' rpt-charts--grid' : '';
  return '<div class="rpt-charts' + grid + '">' + panels + capped + '</div>';
}

/** Panels beyond this count print two to a row (derive.js weighs the same). */
export const CHART_GRID_AFTER = 3;

/**
 * printBars(rows) — ranked horizontal bars. `rows` = [{ label, value }].
 *
 * The bar length is a share of the LARGEST value in the set, which is a
 * within-set comparison and nothing more. A null value draws NO bar and prints
 * a dash — a zero-length bar and "not captured" look identical on paper, and
 * only one of them is true.
 */
export function printBars(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  if (!list.length) return printNote('Nothing was captured to rank.');
  const measured = list.filter((r) => isMeasured(r.value));
  const max = measured.length ? Math.max(...measured.map((r) => Math.abs(Number(r.value)))) : 0;
  return '<ul class="rpt-bars">' + list.map((r) => {
    const has = isMeasured(r.value);
    const w = (has && max > 0) ? Math.max(1, Math.round((Math.abs(Number(r.value)) / max) * 100)) : 0;
    const bar = has
      ? '<span class="rpt-bar-fill" style="width:' + escapeHtml(String(w)) + '%"></span>'
      : '';
    return '<li class="rpt-bar">'
      + '<span class="rpt-bar-label">' + escapeHtml(String(r.label || '—')) + '</span>'
      + '<span class="rpt-bar-track" aria-hidden="true">' + bar + '</span>'
      + '<span class="rpt-bar-value">' + (has ? num(r.value) : dash(null)) + '</span>'
      + '</li>';
  }).join('') + '</ul>';
}

// ── Owner language for read-model metric keys ────────────────────────────────
//
// The briefing's movers are keyed by METRIC SLUG. Printing "streamsTotal moved
// the most" would put a field name in someone's PDF, so the slug is mapped here
// exactly as the engine maps it for the headline. An unmapped key falls back to
// a neutral phrase rather than leaking the slug.
const MOVER_LABELS = Object.freeze({
  followers: 'Followers',
  engagement: 'Engagement',
  postViews: 'Post views',
  streamsTotal: 'Streams',
});
function moverLabel(key) {
  return MOVER_LABELS[key] || 'One measure';
}

// ── The renderers, one per engine `kind` ─────────────────────────────────────

// 2026-09-24 optimize-16 (U24) — a change that is not like-for-like says why,
// in words, beside its figure (the engine's `deltaPctReason`), so a partly
// captured earlier period or a total whose accounts changed never reads as a
// clean movement. No reason → an empty cell.
const MOVER_NOTES = Object.freeze({
  thin: 'Earlier period only partly captured',
  'cohort-change': 'An account joined the total — not comparable',
  missing: 'No earlier capture to compare',
  zero: 'Earlier value was 0 — no percentage',
});

function _moverList(data) {
  return factTable([
    { key: 'metricKey', label: 'Measure', render: (v) => escapeHtml(moverLabel(v)) },
    { key: 'current', label: 'This period', align: 'end', render: (v) => num(v) },
    { key: 'prior', label: 'Before', align: 'end', render: (v) => num(v) },
    { key: 'delta', label: 'Change', align: 'end', render: (v) => num(v) },
    { key: 'deltaPct', label: 'Change %', align: 'end', render: (v) => pct(v) },
    { key: 'deltaPctReason', label: 'Note', render: (v) => escapeHtml(MOVER_NOTES[v] || '') },
  ], data);
}

function _surgeList(data) {
  return factTable([
    { key: 'title', label: 'What', render: (v) => dash(v) },
    { key: 'kind', label: 'Kind', render: (v) => escapeHtml(v === 'release' ? 'Release' : 'Post') },
    { key: 'platform', label: 'Service', render: (v) => dash(v) },
    { key: 'prev', label: 'Before', align: 'end', render: (v) => num(v) },
    { key: 'curr', label: 'Now', align: 'end', render: (v) => num(v) },
    { key: 'growthPct', label: 'Change %', align: 'end', render: (v) => pct(v) },
  ], data);
}

function _signalList(data) {
  return factTable([
    { key: 'date', label: 'Date', render: (v) => isoDate(v) },
    { key: 'label', label: 'Crossed', render: (v) => dash(v) },
  ], data);
}

// 2026-09-25 optimize-16 w2b2 (u28): period.coming-up's dated list. Every
// cell is a serializer field (kindWord, title, dayText) — nothing is derived.
function _datedList(data) {
  return factTable([
    { key: 'dayText', label: 'When', render: (v) => dash(v) },
    { key: 'kindWord', label: 'What', render: (v) => dash(v) },
    { key: 'title', label: 'Name', render: (v) => dash(v) },
  ], Array.isArray(data) ? data : []);
}

function _timeline(data) {
  return factTable([
    { key: 'date', label: 'Date', render: (v) => isoDate(v) },
    { key: 'label', label: 'Milestone', render: (v) => dash(v) },
  ], data);
}

function _multiLineChart(data) {
  const platforms = (data && Array.isArray(data.platforms)) ? data.platforms : [];
  // 2026-09-27 (u28 integration): the owner-language service and account
  // ("Instagram · @themrsynthman"), never the raw key (`instagram_2`).
  return printLineChart(platforms.map((p) => ({
    label: (p && (p.label || (p.platformKey ? platformAccountLabel(p) : ''))) || 'Service',
    points: (p && p.points) || [],
  })));
}

// numbers-17 U5: a release's movement is its COMBINED gain (each service over
// its own dates, added) -- `combinedGain.gain` when the row carries it, else
// `weekAbs` (the engine sets weekAbs = combinedGain on these rows). Never a
// Spotify 7-day figure and never a sum made here.
function _gainOf(r) {
  if (!r) return null;
  const cg = r.combinedGain;
  const g = cg && typeof cg === 'object' ? cg.gain : cg;
  if (isMeasured(g)) return Number(g);
  return isMeasured(r.weekAbs) ? Number(r.weekAbs) : null;
}

// Item 1 fix: `value` is the release's MOVEMENT (weekAbs) — never its
// lifetime total. A release with no measurable movement (weekAbs === null,
// no valid prior capture to diff against) has no bar and no fabricated
// number; printBars already renders a null value as a dash rather than a
// zero-width bar (see its own `isMeasured` gate) — falling back to `total`
// here used to print a bar sized by an unrelated lifetime figure and label
// it as if it were this window's change.
function _rankedBars(data) {
  const rows = (Array.isArray(data) ? data : []).map((r) => ({
    label: (r && r.title) || 'Untitled release',
    value: _gainOf(r),
  }));
  return printBars(rows);
}

function _releaseTable(data) {
  return factTable([
    { key: 'title', label: 'Release', render: (v) => dash(v) },
    { key: 'releaseDate', label: 'Released', render: (v) => isoDate(v) },
    { key: 'total', label: 'Total streams', align: 'end', render: (v) => num(v) },
    { key: 'weekAbs', label: 'Streams gained', align: 'end', render: (v, row) => _signedNum(_gainOf(row)) },
    { key: 'weekDelta', label: 'Change %', align: 'end', render: (v) => pct(v) },
  ], data);
}

function _curatorTable(data) {
  return factTable([
    { key: 'name', label: 'Curator', render: (v) => dash(v) },
    { key: 'pitches', label: 'Pitched', align: 'end', render: (v) => num(v) },
    { key: 'accepted', label: 'Accepted', align: 'end', render: (v) => num(v) },
    { key: 'rejected', label: 'Declined', align: 'end', render: (v) => num(v) },
    { key: 'pending', label: 'Waiting', align: 'end', render: (v) => num(v) },
    { key: 'acceptRatePct', label: 'Accept rate', align: 'end', render: (v) => pct(v) },
  ], data);
}

/**
 * `table` is emitted by two different sections (the full catalog, and the
 * curator list). Choosing columns by a FIELD THE ROW ACTUALLY HAS is the only
 * honest discriminator available — the block carries no schema id — and an
 * unrecognised row shape prints a stated note rather than a table of guessed
 * columns.
 */
function _table(data) {
  const rows = Array.isArray(data) ? data : [];
  if (!rows.length) return printNote('Nothing was captured for this table.');
  const first = rows[0] || {};
  if ('title' in first || 'releaseDate' in first) return _releaseTable(rows);
  if ('pitches' in first || 'acceptRatePct' in first) return _curatorTable(rows);
  return printNote('This table could not be printed in this build.');
}

/**
 * `post-table` — FIELD NAMES, VERIFIED AGAINST THE SOURCE (report R3 item 4
 * follow-on): `loadPostHistory`'s own row shape (post-history-read-model.js)
 * carries `{ platform, basePlatform, publishedAt, … }` — camelCase, not the
 * `platform_key`/`base_platform`/`posted_at` snake_case this renderer used to
 * read. Neither of those ever existed on a row, so the Service and Posted
 * columns printed a dash for every post regardless of what was captured, and
 * content.js's own `platformKeys` bridge entity (built the same wrong way)
 * was always empty. Fixed to the real field names.
 */
function _postTable(data) {
  return factTable([
    { key: 'caption', label: 'Post', render: (v, row) => dash(v || (row && row.title)) },
    { key: 'platform', label: 'Service', render: (v, row) => svc(v || (row && row.basePlatform)) },
    { key: 'publishedAt', label: 'Posted', render: (v) => isoDate(v) },
    { key: 'views', label: 'Views', align: 'end', render: (v) => num(v) },
    { key: 'likes', label: 'Likes', align: 'end', render: (v) => num(v) },
    {
      key: 'typicalMultiple',
      label: 'Vs typical',
      align: 'end',
      // Null is "this account has no baseline to compare against", not "average".
      render: (v) => (isMeasured(v) ? escapeHtml('×' + String(Math.round(Number(v) * 10) / 10)) : dash(null)),
    },
  ], data);
}

function _aggregateStrip(data) {
  const d = data && typeof data === 'object' ? data : {};
  return factPairs(Object.keys(d)
    .filter((k) => typeof d[k] === 'number' || d[k] == null)
    .slice(0, 8)
    .map((k) => ({ label: _humanKey(k), html: num(d[k]) })));
}

function _funnel(data) {
  const d = data && typeof data === 'object' ? data : {};
  return factPairs([
    { label: 'Submitted', html: num(d.submitted) },
    { label: 'Accepted', html: num(d.accepted) },
    { label: 'Declined', html: num(d.rejected) },
    { label: 'Waiting', html: num(d.pending) },
    { label: 'Accept rate', html: pct(d.acceptRatePct) },
  ]);
}

function _spend(data) {
  const d = data && typeof data === 'object' ? data : {};
  return factPairs([
    { label: 'Credits spent', html: num(d.totalCredits) },
    { label: 'Credits refunded', html: num(d.refundedCredits) },
    { label: 'Cost per acceptance', html: num(d.costPerAcceptance) },
  ]);
}

function _coverageGrid(data) {
  const accounts = Array.isArray(data) ? data : [];
  const rows = [];
  for (const a of accounts) {
    for (const p of (Array.isArray(a && a.platforms) ? a.platforms : [])) {
      rows.push(p);
    }
  }
  return factTable([
    { key: 'platformKey', label: 'Connection', render: (v, row) => conn(v || (row && row.basePlatform)) },
    { key: 'daysWithSnapshots', label: 'Days captured', align: 'end', render: (v) => num(v) },
    { key: 'currentGapDays', label: 'Days since last', align: 'end', render: (v) => num(v) },
    { key: 'lastSnapshotDate', label: 'Last capture', render: (v) => isoDate(v) },
  ], rows);
}

function _lineageTable(data) {
  const platforms = (data && Array.isArray(data.platforms)) ? data.platforms : [];
  return factTable([
    { key: 'platformKey', label: 'Service', render: (v) => conn(v) },
    { key: 'lastSyncedAt', label: 'Brought in', render: (v) => isoDate(v) },
    { key: 'latestSourceOrigin', label: 'How it arrived', render: (v) => dash(v) },
  ], platforms);
}

function _geoRows(geo) {
  const out = [];
  for (const p of (Array.isArray(geo && geo.platforms) ? geo.platforms : [])) {
    for (const scope of (Array.isArray(p && p.scopes) ? p.scopes : [])) {
      for (const e of (Array.isArray(scope && scope.entries) ? scope.entries : [])) {
        out.push({
          place: e && e.name,
          scope: scope && scope.label,
          service: p && (p.label || p.platformKey),
          value: e && (e.value != null ? e.value : e.listeners),
        });
      }
    }
  }
  return out;
}

function _geoTable(data) {
  // S9 final-QA P3-5: sorted before it is cut. A Top-N that is not ranked is
  // not a Top-N — it is whichever rows the flattening loop happened to reach
  // first, which for `_geoRows` is platform order, not size order.
  const rows = _geoRows(data)
    .slice()
    .sort((a, b) => (b.value != null ? b.value : -1) - (a.value != null ? a.value : -1));
  if (!rows.length) return printNote('No per-song geography has been captured, so no places are listed.');
  return factTable([
    { key: 'place', label: 'Place', render: (v) => dash(v) },
    { key: 'scope', label: 'Kind', render: (v) => dash(v) },
    { key: 'service', label: 'Service', render: (v) => dash(v) },
    { key: 'value', label: 'Listeners', align: 'end', render: (v) => num(v) },
  ], rows, { noun: 'places' });
}

/**
 * `geo-map` on paper. The screen's world map is an interactive instrument; a
 * printed page cannot carry its hover readout, so the same data prints as a
 * ranked place table. That is a deliberate re-derivation for the medium — the
 * §2.5b rule that dark-theme charts are re-derived for paper rather than
 * screenshotted applies to the map at full strength.
 */
function _geoMap(data) {
  const d = data && typeof data === 'object' ? data : {};
  const rows = [
    ...(Array.isArray(d.countries) ? d.countries : []).map((c) => ({ ...c, kind: 'Country' })),
    ...(Array.isArray(d.cities) ? d.cities : []).map((c) => ({ ...c, kind: 'City' })),
  ];
  if (!rows.length) return printNote('No place has reported audience, so no geography is printed.');
  // S9 final-QA P3-5: countries and cities arrive already sorted within their
  // own list, but concatenated they interleave two rankings — so the combined
  // table is ranked once, here, before the page budget cuts it. This is the
  // block that grew a single `.rpt-page` to ~20 pages tall.
  rows.sort((a, b) => {
    const av = a && (a.value != null ? a.value : a.listeners);
    const bv = b && (b.value != null ? b.value : b.listeners);
    return (bv != null ? bv : -1) - (av != null ? av : -1);
  });
  return factTable([
    { key: 'name', label: 'Place', render: (v) => dash(v) },
    { key: 'kind', label: 'Kind', render: (v) => dash(v) },
    { key: 'value', label: 'Share', align: 'end', render: (v, row) => num(v != null ? v : (row && row.listeners)) },
  ], rows, { noun: 'places' });
}

function _demographics(data) {
  const d = data && typeof data === 'object' ? data : {};
  const buckets = Array.isArray(d.buckets) ? d.buckets
    : (Array.isArray(d.age) ? d.age : []);
  if (!buckets.length) return printNote('No connection reported age or gender, so none is printed.');
  return printBars(buckets.map((b) => ({
    label: (b && (b.label || b.bucket)) || '—',
    value: (b && (b.pct != null ? b.pct : b.value)),
  })));
}

function _audienceOrientation(data) {
  const d = data && typeof data === 'object' ? data : {};
  const disc = d.discovery && typeof d.discovery === 'object' ? d.discovery : null;
  const cap = d.capability && typeof d.capability === 'object' ? d.capability : {};
  const platforms = Array.isArray(cap.platforms) ? cap.platforms : [];
  const pairs = [];
  if (disc && disc.total != null) {
    pairs.push({ label: 'Combined reach (orientation only)', html: num(disc.total) });
  }
  pairs.push({ label: 'Connections pooled', html: num(platforms.length) });
  return factPairs(pairs)
    + (platforms.length
      ? '<p class="rpt-note">Pooled from '
        + platforms.map((p) => escapeHtml(String(
          typeof p === 'string' ? platformAccountLabel({ platformKey: p }) : ((p && (p.label || p.platformKey)) || 'a connection'),
        ))).join(', ')
        + '. A person followed on two connections is counted on both.</p>'
      : '');
}

// ── UNIT R1 block kinds — renderer-side only ─────────────────────────────────
//
// The four renderers below draw block `kind`s that electron/v2/report/
// catalog.js and sections/*.js do NOT emit yet (verified: `SECTIONS` in
// catalog.js and `SERIALIZERS` in sections/index.js have no
// audience-geo-movement / conversation-depth / pitch-lifecycle / source-mix
// entries as of this unit). Per this repo's renderer-view-builder remit, the
// catalog row and the `serialize(entry, ctx)` function are BACKEND artifacts
// (catalog.js's own header: "the vocabulary lives in main and not the
// renderer") — this file only builds what a renderer legitimately owns: the
// HTML for a `kind` once the engine emits one. Each function's doc comment
// states the exact `data` contract the backend gap note (handed off with this
// unit) asks the serializer to produce, verified against the REAL read models
// (electron/v2/read-models/audience-read-model.js's `loadAudienceGeo`,
// comment-intel-read-model.js's `loadCommentIntel`, timeline-read-model.js's
// `loadTimeline`, sources-read-model.js's `loadSources`) rather than guessed.
// They are registered in `RENDERERS` below so the moment a serializer starts
// emitting the kind, the document already knows how to draw it.

/**
 * `geo-movement` — where listeners moved between the two most recent audience
 * geo capture windows. Mirrors `buildGeoMovement()`
 * (renderer/social/adapters/explore-audience-adapter.js:493), the one place
 * this differencing already happens in the tree; the backend gap note asks
 * the serializer to reproduce that same window[0] vs window[1] key/diff over
 * `loadAudienceGeo(accountId, { includeWindows: true })`.
 *
 * data = { scopes: [{ scope, label, platforms: [{ platformKey, label,
 *   available, reason, period, fromDate, toDate, gapDays, movers: [{ code, name,
 *   region, activePct, value, prior, delta }], unpaired: [{ code, name,
 *   value, side: 'new'|'gone' }] }] }] }
 *
 * `period` (item 3.4): the reporting window ('last_7_days', '28day', …) the
 * printed movement was measured over — the two paired captures are guaranteed
 * to share this same period; a platform with no earlier capture of the same
 * period is `available:false` rather than a delta across two different
 * windows.
 *
 * `gapDays` (W7): the whole-day span between the two compared captures — the
 * adapter's own `gapPhrase()` treats it as load-bearing on-screen, printed
 * beside every date range, so it prints here too rather than staying backend-
 * only data with no reader-facing echo.
 *
 * A platform with `available:false` (fewer than two captures, or neither
 * capture carried rows for that scope) contributes no rows and its `reason`
 * is printed verbatim rather than silently dropped — the same E-7 "state it
 * typed" posture `printNote` exists for.
 */
// Item 3.4: humanize the read model's raw `period` string ('last_7_days',
// '28day', …) for the gap note, without inventing a per-value label map for
// values this codebase does not control the vocabulary of (they come from
// whatever a platform's own analytics UI called that window).
function _geoPeriodLabel(period) {
  if (!period) return null;
  const cleaned = String(period).replace(/^last[_-]?/i, '').replace(/_/g, ' ').trim();
  const m = cleaned.match(/^(\d+)\s*(day|days|month|months)$/i);
  if (m) return `${m[1]}-${m[2].toLowerCase().replace(/s$/, '')}`;
  return cleaned || null;
}

function _geoMovement(data) {
  const d = data && typeof data === 'object' ? data : {};
  const scopes = Array.isArray(d.scopes) ? d.scopes : [];
  const rows = [];
  const unreadable = [];
  const newPlaces = [];
  const gonePlaces = [];
  // W7: one gap note per PLATFORM, not per scope — country and city movement
  // for the same platform are differenced over the identical window[0]/[1]
  // pair, so the same gapDays would otherwise print twice.
  const gapNotes = [];
  const gapNotedServices = new Set();
  for (const s of scopes) {
    const scopeLabel = (s && (s.label || s.scope)) || 'Place';
    for (const p of (Array.isArray(s && s.platforms) ? s.platforms : [])) {
      if (!p) continue;
      const service = (p.label || p.platformKey) || 'Service';
      if (p.available !== true) {
        if (p.reason) unreadable.push(String(service) + ': ' + String(p.reason));
        continue;
      }
      if (p.gapDays != null && !gapNotedServices.has(service)) {
        gapNotedServices.add(service);
        const periodNote = p.period ? ' (' + _geoPeriodLabel(p.period) + ' window)' : '';
        gapNotes.push(String(service) + ': ' + String(p.gapDays) + ' day' + (p.gapDays === 1 ? '' : 's')
          + ' between the two compared captures' + periodNote + '.');
      }
      for (const m of (Array.isArray(p.movers) ? p.movers : [])) {
        rows.push({
          place: m && m.name,
          kind: scopeLabel,
          service,
          now: m && m.value,
          before: m && m.prior,
          change: m && (isMeasured(m.delta) ? m.delta : null),
        });
      }
      for (const u of (Array.isArray(p.unpaired) ? p.unpaired : [])) {
        const label = String((u && u.name) || '—') + ' (' + service + ')';
        if (u && u.side === 'gone') gonePlaces.push(label);
        else newPlaces.push(label);
      }
    }
  }
  rows.sort((a, b) => Math.abs((b.change != null ? b.change : 0)) - Math.abs((a.change != null ? a.change : 0)));

  const table = rows.length ? factTable([
    { key: 'place', label: 'Place', render: (v) => dash(v) },
    { key: 'kind', label: 'Kind', render: (v) => dash(v) },
    { key: 'service', label: 'Service', render: (v) => dash(v) },
    { key: 'now', label: 'Now', align: 'end', render: (v) => num(v) },
    { key: 'before', label: 'Before', align: 'end', render: (v) => num(v) },
    { key: 'change', label: 'Change', align: 'end', render: (v) => num(v) },
  ], rows, { noun: 'places' }) : '';

  const notes = [];
  if (gapNotes.length) {
    notes.push(printNote(gapNotes.join(' ')));
  }
  if (unreadable.length) {
    notes.push(printNote('No movement could be measured — ' + unreadable.join('; ') + '.'));
  }
  if (newPlaces.length) {
    notes.push(printNote('New in the latest capture, no prior to compare: ' + newPlaces.slice(0, 10).join(', ')
      + (newPlaces.length > 10 ? ' and ' + (newPlaces.length - 10) + ' more' : '') + '.'));
  }
  if (gonePlaces.length) {
    notes.push(printNote('In the prior capture but absent from the latest: ' + gonePlaces.slice(0, 10).join(', ')
      + (gonePlaces.length > 10 ? ' and ' + (gonePlaces.length - 10) + ' more' : '') + '.'));
  }
  if (!table && !notes.length) return printNote('No audience geography capture is stored yet, so no movement can be shown.');
  return table + notes.join('');
}

/**
 * `comment-depth` — comment volume and engagement share by platform, by week.
 * data contract matches `loadCommentIntel(accountId, { depth: true })`'s
 * `depthByPlatform` field VERBATIM (comment-intel-read-model.js:99-113),
 * flattened with a `label` the backend gap note asks the serializer to add
 * (owner-language platform name) alongside the raw `platform` key.
 *
 * data = { platforms: [{ platform, label, dateBasis: 'posted'|
 *   'captured-fallback', weeks: [{ weekStart, comments, likedShare,
 *   repliedShare }] }] }
 *
 * `likedShare`/`repliedShare` are 0..1 fractions or null (never measured that
 * week) — printed with `sharePct`, never `pct`, because a share is not itself
 * a change.
 */
function _commentDepth(data) {
  const d = data && typeof data === 'object' ? data : {};
  const platforms = Array.isArray(d.platforms) ? d.platforms : [];
  const rows = [];
  const approximate = [];
  for (const p of platforms) {
    if (!p) continue;
    const service = (p.label || p.platform) || 'Service';
    if (p.dateBasis && p.dateBasis !== 'posted') approximate.push(String(service));
    for (const w of (Array.isArray(p.weeks) ? p.weeks : [])) {
      rows.push({
        service,
        week: w && w.weekStart,
        comments: w && w.comments,
        liked: w && w.likedShare,
        replied: w && w.repliedShare,
      });
    }
  }
  if (!rows.length) return printNote('No comments were captured in this window, so no depth can be shown.');
  rows.sort((a, b) => (a.week < b.week ? -1 : a.week > b.week ? 1 : (a.service < b.service ? -1 : 1)));
  const table = factTable([
    { key: 'service', label: 'Service', render: (v) => dash(v) },
    { key: 'week', label: 'Week of', render: (v) => isoDate(v) },
    { key: 'comments', label: 'Comments', align: 'end', render: (v) => num(v) },
    { key: 'liked', label: 'Liked share', align: 'end', render: (v) => sharePct(v) },
    { key: 'replied', label: 'Replied share', align: 'end', render: (v) => sharePct(v) },
  ], rows, { noun: 'weeks' });
  const note = approximate.length
    ? printNote('Dates are capture-based, not authored, for: ' + approximate.join(', ') + '.')
    : '';
  return table + note;
}

/**
 * `pitch-lifecycle` — the pitching funnel bucketed by week, over the report
 * window. Sourced from `loadTimeline(accountId, opts)`'s `lanes.pitching`
 * (timeline-read-model.js:300-365) — an EVENT list of `{ kind: 'submitted'|
 * 'accepted'|'rejected'|'status', date, platform, trackTitle, curator }`. No
 * bucketed funnel-over-time exists in any read model (E-9: no new collector),
 * so the backend gap note asks the serializer to Monday-bucket this lane
 * itself (the same convention comment-intel-read-model.js's `_mondayOf`
 * already uses) rather than inventing a second query.
 *
 * data = { weeks: [{ weekStart, submitted, accepted, rejected, other }] }
 * (`other` = 'status' kind events — a stage change with no accept/reject yet,
 * e.g. moved to "in review").
 */
function _pitchLifecycle(data) {
  const d = data && typeof data === 'object' ? data : {};
  const weeks = Array.isArray(d.weeks) ? d.weeks : [];
  if (!weeks.length) return printNote('No pitching activity fell in this window, so no funnel is shown.');
  const sorted = weeks.slice().sort((a, b) => ((a && a.weekStart) < (b && b.weekStart) ? -1 : 1));
  return factTable([
    { key: 'weekStart', label: 'Week of', render: (v) => isoDate(v) },
    { key: 'submitted', label: 'Submitted', align: 'end', render: (v) => num(v) },
    { key: 'accepted', label: 'Accepted', align: 'end', render: (v) => num(v) },
    { key: 'rejected', label: 'Declined', align: 'end', render: (v) => num(v) },
    { key: 'other', label: 'Other movement', align: 'end', render: (v) => num(v) },
  ], sorted, { noun: 'weeks' });
}

/**
 * `source-mix-shift` — how each platform's discovery/source breakdown shifted
 * between the two most recent captures. Mirrors `loadSourceMix()`'s `change`/
 * `gone` derivation (renderer/social/adapters/explore-audience-adapter.js:
 * 623-689) over `loadSources(accountId, { includeWindows: true })`
 * (sources-read-model.js) — the backend gap note asks the serializer to
 * reproduce that same latest-vs-prior-window diff.
 *
 * data = { platforms: [{ platformKey, label, fromDate, toDate,
 *   change: [{ source, pct, deltaPts }], gone: [{ source, priorPct }] }] }
 *
 * SHARE OF MEASURED MIX ONLY (the adapter's own audit rule, carried
 * verbatim): `pct`/`deltaPts` are shares of a platform's own breakdown, never
 * a listener volume — there is no compatible total stored beside them.
 * `deltaPts` null means the source was not in the PRIOR window's breakdown at
 * all, not a rise from a measured 0%.
 */
function _sourceMixShift(data) {
  const d = data && typeof data === 'object' ? data : {};
  const platforms = Array.isArray(d.platforms) ? d.platforms : [];
  const rows = [];
  const goneNotes = [];
  for (const p of platforms) {
    if (!p) continue;
    const service = (p.label || p.platformKey) || 'Service';
    for (const c of (Array.isArray(p.change) ? p.change : [])) {
      rows.push({
        service,
        source: c && c.source,
        share: c && c.pct,
        deltaPts: c && c.deltaPts,
      });
    }
    const gone = (Array.isArray(p.gone) ? p.gone : [])
      .map((g) => String((g && g.source) || '—') + ' (was ' + (isMeasured(g && g.priorPct) ? sharePct(g.priorPct) : '—') + ')');
    if (gone.length) goneNotes.push(String(service) + ': ' + gone.join(', '));
  }
  if (!rows.length && !goneNotes.length) {
    return printNote('No source-mix capture is stored for two windows yet, so no shift can be shown.');
  }
  const table = rows.length ? factTable([
    { key: 'service', label: 'Service', render: (v) => dash(v) },
    { key: 'source', label: 'Source', render: (v) => dash(v) },
    { key: 'share', label: 'Share now', align: 'end', render: (v) => sharePct(isMeasured(v) ? Number(v) / 100 : null) },
    { key: 'deltaPts', label: 'Change (pts)', align: 'end', render: (v) => (isMeasured(v) ? pct(v) : dash(null)) },
  ], rows, { noun: 'sources' }) : printNote('No source shifted between the two most recent captures.');
  const note = goneNotes.length
    ? printNote('No longer in the latest breakdown: ' + goneNotes.join('; ') + '.')
    : '';
  return table + note;
}

// ── UNIT R2 block kinds — renderer-side only ─────────────────────────────────
//
// The four renderers below draw block `kind`s that electron/v2/report/
// catalog.js and sections/*.js now emit (content.trajectories/share-led,
// streaming.release-source-mix, comparisons.recipe) as of this unit. Same
// posture as the R1 block kinds above: the catalog row and the
// `serialize(entry, ctx)` function are backend artifacts; this file only
// builds the HTML for a `kind` once a serializer emits one, verified against
// the real serializer's own `data` contract (not guessed).

/**
 * `post-trajectories` — day-aligned post series, grouped by publish-week
 * cohort. data = { groupBy, metric, cohorts: [{key,label,postCount}],
 *   posts: [{ postId, caption, platform, platformLabel, cohortLabel, thin,
 *   pointCount, latestValue, latestDayOffset, series: [{x,v}] }] }
 * (electron/v2/report/sections/content.js's `serializeTrajectories`).
 *
 * A chart panel per drawable post (capped at SERIES_CLASSES, same cap
 * `printLineChart` already draws to) plus a table of every post so a cohort
 * that didn't make the chart still prints its own row. `x` is a day offset,
 * not a calendar date — printed as "day N" so the chart's x-axis reads
 * honestly rather than borrowing the date formatter for a non-date value.
 */
function _postTrajectories(data) {
  const d = data && typeof data === 'object' ? data : {};
  const posts = Array.isArray(d.posts) ? d.posts : [];
  if (!posts.length) return printNote('No posts trace growth after publish in this window.');
  const metricLabel = d.metric === 'engagementRate' ? 'Engagement rate' : 'Views';

  const chartable = posts
    .filter((p) => p && Array.isArray(p.series) && p.series.length >= 2)
    .slice()
    .sort((a, b) => (isMeasured(b.latestValue) ? Number(b.latestValue) : -1) - (isMeasured(a.latestValue) ? Number(a.latestValue) : -1))
    .slice(0, SERIES_CLASSES);
  const chart = chartable.length
    ? printLineChart(chartable.map((p) => ({
      label: String(p.caption || 'Untitled post'),
      points: p.series.map((pt) => ({ date: 'day ' + pt.x, value: pt.v })),
    })))
    : printNote('No post has two or more captures, so no growth line is drawn.');

  const rows = posts.map((p) => ({
    cohortLabel: p.cohortLabel,
    caption: p.caption,
    platformLabel: p.platformLabel || p.platform,
    pointCount: p.pointCount,
    latestDayOffset: p.latestDayOffset,
    latestValue: p.latestValue,
  }));
  const table = factTable([
    { key: 'cohortLabel', label: 'Cohort', render: (v) => dash(v) },
    { key: 'caption', label: 'Post', render: (v) => dash(v) },
    { key: 'platformLabel', label: 'Service', render: (v) => dash(v) },
    { key: 'pointCount', label: 'Captures', align: 'end', render: (v) => num(v) },
    { key: 'latestDayOffset', label: 'Latest day', align: 'end', render: (v) => num(v) },
    { key: 'latestValue', label: metricLabel, align: 'end', render: (v) => num(v) },
  ], rows, { noun: 'posts' });

  return chart + table;
}

/**
 * `release-source-mix` — one release's Pandora source-category shares across
 * every dated capture window. data = { releaseId, windows: [{ capturedAt,
 *   categories: [{category,pct,streams}] }], topSources: [{name,sourceType,
 *   streams,category}] } (streaming.js's `serializeReleaseSourceMix`, one
 * block per picked release — `windows` is already oldest-first).
 *
 * One line PER CATEGORY across the windows (never a listener volume — pct is
 * a share of the release's own breakdown), plus a table of the latest
 * window's named top sources for context.
 */
function _releaseSourceMix(data) {
  const d = data && typeof data === 'object' ? data : {};
  const windows = Array.isArray(d.windows) ? d.windows : [];
  if (!windows.length) return printNote('No source-mix capture is stored for this release yet.');

  const byCategory = new Map();
  for (const w of windows) {
    for (const c of (Array.isArray(w && w.categories) ? w.categories : [])) {
      if (!c || !c.category) continue;
      if (!byCategory.has(c.category)) byCategory.set(c.category, []);
      byCategory.get(c.category).push({ date: w.capturedAt, value: isMeasured(c.pct) ? Number(c.pct) : null });
    }
  }
  const chart = byCategory.size
    ? printLineChart(Array.from(byCategory.entries()).map(([category, points]) => ({ label: category, points })))
    : printNote('No category share was captured across these windows.');

  const top = Array.isArray(d.topSources) ? d.topSources : [];
  const table = top.length ? factTable([
    { key: 'name', label: 'Source', render: (v) => dash(v) },
    { key: 'category', label: 'Category', render: (v) => dash(v) },
    { key: 'streams', label: 'Streams', align: 'end', render: (v) => num(v) },
  ], top, { noun: 'sources' }) : '';

  return chart + table;
}

/**
 * `share-led-content` — posts ranked by shares (or saves) per view. data =
 * { basis: 'shares'|'saves', posts: [{ postId, caption, platform,
 *   platformLabel, views, basisValue, ratio }] } (content.js's
 * `serializeShareLed` — `ratio` is `basisValue/views` as a percentage,
 * already rounded by the serializer).
 */
function _shareLedContent(data) {
  const d = data && typeof data === 'object' ? data : {};
  const posts = Array.isArray(d.posts) ? d.posts : [];
  if (!posts.length) return printNote('No post has a measured ' + (d.basis || 'shares') + '-per-view ratio in this window.');
  const basisLabel = d.basis === 'saves' ? 'Saves' : 'Shares';

  const bars = printBars(posts.slice(0, 10).map((p) => ({
    label: String(p.caption || 'Untitled post'),
    value: p.ratio,
  })));
  const table = factTable([
    { key: 'caption', label: 'Post', render: (v) => dash(v) },
    { key: 'platformLabel', label: 'Service', render: (v) => dash(v) },
    { key: 'views', label: 'Views', align: 'end', render: (v) => num(v) },
    { key: 'basisValue', label: basisLabel, align: 'end', render: (v) => num(v) },
    { key: 'ratio', label: basisLabel + ' per 100 views', align: 'end', render: (v) => num(v) },
  ], posts, { noun: 'posts' });
  return bars + table;
}

/**
 * `composed-comparison` — the analyst's own posts-or-releases comparison,
 * subjects and alignment they chose on the section pick itself. data = {
 *   mode: 'posts'|'releases', metric, align, norm,
 *   panels: [{ id, title, subtitle, status: 'series'|'refused', unit,
 *     points?: [{x,v}],            // posts
 *     lanes?: [{platformKey,points:[{x,v}]}],  // releases
 *     coverage?, reason? }] }
 * (electron/v2/report/sections/compare.js's `serializeRecipeComparison`).
 *
 * EVERY PANEL IS ITS OWN AXIS (I-4) — each becomes its own entry in
 * `printLineChart`'s series list, which already draws every entry on its own
 * scale; nothing here merges two subjects' points into one line. A release
 * panel's per-platform lanes are flattened into one series PER LANE, labelled
 * with the release title so they read as "that release, that service" without
 * being summed into the release's own total.
 */
function _composedComparison(data) {
  const d = data && typeof data === 'object' ? data : {};
  const panels = Array.isArray(d.panels) ? d.panels : [];
  if (!panels.length) return printNote('No subject was compared.');

  const series = [];
  for (const p of panels) {
    if (!p || p.status !== 'series') continue;
    if (Array.isArray(p.lanes)) {
      for (const l of p.lanes) {
        series.push({
          label: String(p.title || 'Release') + ' · ' + ((l && l.platformKey) ? getPlatformMeta(String(l.platformKey)).name : 'service'),
          points: (l && Array.isArray(l.points) ? l.points : []).map((pt) => ({ date: 'day ' + pt.x, value: pt.v })),
        });
      }
    } else if (Array.isArray(p.points)) {
      series.push({
        label: String(p.title || 'Untitled'),
        points: p.points.map((pt) => ({ date: 'day ' + pt.x, value: pt.v })),
      });
    }
  }
  const chart = series.length ? printLineChart(series) : printNote('No chosen subject has a drawable series.');

  const refused = panels.filter((p) => p && p.status === 'refused');
  const refusedNote = refused.length
    ? refused.map((p) => printNote((p.title ? String(p.title) + ': ' : '') + (p.reason || 'Could not be drawn.'))).join('')
    : '';

  const coverageRows = panels.map((p) => ({
    title: p && p.title,
    coverage: p && p.status === 'series' ? p.coverage : 'not comparable — see the panel above',
  }));
  const coverage = factPairs(coverageRows.map((r) => ({ label: r.title || 'Subject', html: dash(r.coverage) })));

  return chart + refusedNote + coverage;
}

/**
 * `repeat-commenters` — commenters who left 2 or more comments across this
 * artist's posts. data = { repeatCommenters: [{ author, count, platforms,
 *   lastSeen }] } (comment-intel-read-model.js's own `repeatCommenters`
 * field, unmodified — audience.js's `serializeConversationDepth` (report R3,
 * item 1) prints it verbatim rather than re-deriving it).
 */
function _repeatCommenters(data) {
  const d = data && typeof data === 'object' ? data : {};
  const rows = (Array.isArray(d.repeatCommenters) ? d.repeatCommenters : []).map((c) => ({
    author: c && c.author,
    count: c && c.count,
    platforms: c && Array.isArray(c.platforms) ? c.platforms.join(', ') : null,
    lastSeen: c && c.lastSeen,
  }));
  if (!rows.length) return printNote('No commenter left more than one comment in this window.');
  return factTable([
    { key: 'author', label: 'Commenter', render: (v) => dash(v) },
    { key: 'count', label: 'Comments', align: 'end', render: (v) => num(v) },
    { key: 'platforms', label: 'Services', render: (v) => dash(v) },
    { key: 'lastSeen', label: 'Last seen', render: (v) => isoDate(v) },
  ], rows, { noun: 'commenters' });
}

/**
 * `pitch-platform-funnel` — the submitted/accepted/rejected/pending funnel,
 * broken out per platform. data = [{ platformKey, label, submitted, pending,
 *   accepted, rejected, acceptRatePct }] (pitch-roi-read-model.js's own
 * `funnel.perPlatform` field — pitching.js's `serializeResultsSpend`, report
 * R3 item 2).
 */
function _pitchPlatformFunnel(data) {
  const rows = Array.isArray(data) ? data : [];
  if (!rows.length) return printNote('No platform has recorded pitching activity for this artist.');
  return factTable([
    { key: 'label', label: 'Platform', render: (v, row) => dash(v || (row && row.platformKey)) },
    { key: 'submitted', label: 'Submitted', align: 'end', render: (v) => num(v) },
    { key: 'accepted', label: 'Accepted', align: 'end', render: (v) => num(v) },
    { key: 'rejected', label: 'Declined', align: 'end', render: (v) => num(v) },
    { key: 'pending', label: 'Waiting', align: 'end', render: (v) => num(v) },
    { key: 'acceptRatePct', label: 'Accept rate', align: 'end', render: (v) => pct(v) },
  ], rows);
}

/**
 * `pitch-aging` — pending pitches, oldest first. data = [{ trackTitle,
 *   curator, platform, datePitched, ageDays }] (pitch-roi-read-model.js's own
 * `aging` field — report R3 item 2). `ageDays` is null when `datePitched` was
 * never captured; such rows already sort last (the read model's own rule),
 * and a null age prints a dash rather than the youngest-looking "0".
 */
function _pitchAging(data) {
  const rows = Array.isArray(data) ? data : [];
  if (!rows.length) return printNote('No pitch is waiting on a response right now.');
  return factTable([
    { key: 'trackTitle', label: 'Track', render: (v) => dash(v) },
    { key: 'curator', label: 'Curator', render: (v) => dash(v) },
    { key: 'platform', label: 'Platform', render: (v) => dash(v) },
    { key: 'datePitched', label: 'Pitched', render: (v) => isoDate(v) },
    { key: 'ageDays', label: 'Days waiting', align: 'end', render: (v) => num(v) },
  ], rows, { noun: 'pending pitches' });
}

/**
 * `pitch-by-song` — pitch_song_stats reshaped per song. data = [{
 *   platformKey, slug, trackTitle, artistName, popularityScore,
 *   popularityThreshold, totalCredits, refundedCredits, approvedCount,
 *   approvalPct, recipients, responses, shared, genres, capturedAt }]
 * (pitch-roi-read-model.js's own `bySong` field — report R3 item 2. Today
 * always platform_key='submithub' per that read model's own header, but the
 * table prints whatever platform each row actually carries rather than
 * assuming.)
 */
function _pitchBySong(data) {
  const rows = Array.isArray(data) ? data : [];
  if (!rows.length) return printNote('No per-song campaign stats have been captured for this artist.');
  return factTable([
    { key: 'trackTitle', label: 'Song', render: (v) => dash(v) },
    { key: 'platformKey', label: 'Platform', render: (v) => svc(v) },
    { key: 'totalCredits', label: 'Credits spent', align: 'end', render: (v) => num(v) },
    { key: 'refundedCredits', label: 'Refunded', align: 'end', render: (v) => num(v) },
    { key: 'approvedCount', label: 'Approved', align: 'end', render: (v) => num(v) },
    { key: 'approvalPct', label: 'Approval rate', align: 'end', render: (v) => pct(v) },
    { key: 'recipients', label: 'Recipients', align: 'end', render: (v) => num(v) },
    { key: 'shared', label: 'Shared', align: 'end', render: (v) => num(v) },
  ], rows, { noun: 'songs' });
}

/**
 * `catalog-platform-splits` — the per-platform Total/capture/provenance a
 * catalog release row already carries but Catalog momentum used to flatten
 * away when it printed only the rolled-up `table`/`ranked-bars` blocks
 * (report R3 item 3). data = { releases: [{ id, title, platformTotals: [{
 *   platformKey, total, capturedAt, provenance }], trackingStarted: [{
 *   platform, date, baseline }] }] } (discography-read-model.js's own
 * `platformTotals`/`trackingStarted` fields on each release row, verbatim).
 */
const _PROVENANCE_LABEL = Object.freeze({
  imported: 'Imported', api: 'API', manual: 'Manual', passive: 'Passive capture',
});
function _provenanceLabel(v) {
  if (!v) return dash(null);
  return escapeHtml(_PROVENANCE_LABEL[v] || String(v));
}
function _catalogPlatformSplits(data) {
  const d = data && typeof data === 'object' ? data : {};
  const releases = Array.isArray(d.releases) ? d.releases : [];
  const rows = [];
  const trackingNotes = [];
  for (const r of releases) {
    if (!r) continue;
    for (const pt of (Array.isArray(r.platformTotals) ? r.platformTotals : [])) {
      if (!pt) continue;
      rows.push({
        release: r.title || 'Untitled release',
        platformKey: pt.platformKey,
        total: pt.total,
        capturedAt: pt.capturedAt,
        provenance: pt.provenance,
      });
    }
    for (const ts of (Array.isArray(r.trackingStarted) ? r.trackingStarted : [])) {
      if (!ts) continue;
      trackingNotes.push(String(r.title || 'Untitled release') + ': ' + String(ts.platform || 'a service')
        + ' started being tracked ' + String(ts.date || 'recently').slice(0, 10)
        + ' (baseline ' + (isMeasured(ts.baseline) ? formatFullNumber(Number(ts.baseline)) : '—') + ').');
    }
  }
  if (!rows.length) return printNote('No release has a per-platform capture yet.');
  const table = factTable([
    { key: 'release', label: 'Release', render: (v) => dash(v) },
    { key: 'platformKey', label: 'Service', render: (v) => svc(v) },
    { key: 'total', label: 'Total streams', align: 'end', render: (v) => num(v) },
    { key: 'capturedAt', label: 'Captured', render: (v) => isoDate(v) },
    { key: 'provenance', label: 'Source', render: (v) => _provenanceLabel(v) },
  ], rows, { noun: 'per-platform rows' });
  const note = trackingNotes.length
    ? printNote('Tracking recently began, so these baselines are not a full history: ' + trackingNotes.slice(0, 10).join(' ')
      + (trackingNotes.length > 10 ? ' (' + (trackingNotes.length - 10) + ' more not shown.)' : ''))
    : '';
  return table + note;
}

function _commentList(data) {
  const top = (data && Array.isArray(data.topComments)) ? data.topComments : [];
  if (!top.length) return printNote('No comments were captured, so none are quoted.');
  return '<ul class="rpt-quotes">' + top.slice(0, 12).map((c) => '<li class="rpt-quote">'
    + '<p class="rpt-quote-text">' + dash(c && (c.text || c.comment)) + '</p>'
    + '<p class="rpt-quote-meta">' + dash(c && (c.author || c.username)) + '</p>'
    + '</li>').join('') + '</ul>';
}

/**
 * `release-detail` — per-service splits for one release. FIELD NAMES, VERIFIED
 * AGAINST THE SOURCE (report R3 item 3): `loadReleaseDetail`'s own `table` rows
 * (discography-read-model.js) carry `{ platformKey, total, week, saves,
 * playlists, shazams, purchases, source }` — there is no `weekAbs` and no
 * `capturedAt` on a per-platform row (capturedAt is a whole-release fact, not
 * a per-service one; a release's per-service figures are its running totals).
 * The prior version of this renderer read `row.weekAbs`/`row.capturedAt`,
 * neither of which the row carries, so "Gained" and "Captured" printed a dash
 * for every release regardless of what was actually captured, and the row's
 * own `source` (provenance) was dropped entirely. Fixed to the real field
 * names and a Source column that surfaces `provenance` instead.
 */
function _releaseDetail(data) {
  const d = data && typeof data === 'object' ? data : {};
  const table = Array.isArray(d.table) ? d.table : [];
  const head = factPairs([
    { label: 'Released', html: isoDate(d.releaseDate) },
    { label: 'Kind', html: dash(d.releaseType) },
  ]);
  if (!table.length) {
    return head + printNote('No service has a capture for this release, so no splits are printed.');
  }
  return head + factTable([
    { key: 'platformKey', label: 'Service', render: (v, row) => ((row && row.label) ? dash(row.label) : svc(v)) },
    { key: 'total', label: 'Streams', align: 'end', render: (v) => num(v) },
    { key: 'week', label: 'Gained', align: 'end', render: (v) => num(v) },
    { key: 'source', label: 'Source', render: (v) => _provenanceLabel(v) },
  ], table)
    + '<p class="rpt-note">Each service is printed on its own line, with its own figure and date.</p>';
}

// ── streams-combined (numbers-17 U5, owner ruling 2026-10-12) ────────────────
//
// "Gains should be added and shown as a cumulative 'this is how many streams we
// got' and then also showing us the breakdown per platform." The engine ships
// ONE combined figure (each service's gain over ITS OWN dates, added) with the
// per-service breakdown in the same block (electron/v2/report/sections/
// streaming.js combinedOf): this renderer prints the combined headline, the
// combined lifetime, and the breakdown table beside them -- never one without
// the other. It never adds anything itself.

/** A signed count: "+1,324", "−40", "0". Null is a dash, never 0. */
function _signedNum(v) {
  if (!isMeasured(v)) return dash(null);
  const n = Number(v);
  const mag = formatFullNumber(Math.abs(n));
  return escapeHtml(n > 0 ? '+' + mag : n < 0 ? '−' + mag : mag);
}

/** YouTube Music's counter is display-rounded: a figure that includes it is approximate. */
function _roundedPlatform(p) { return isRoundedService(p); }
function _gainRounded(d) {
  const sv = Array.isArray(d && d.services) ? d.services : [];
  return /^\u2248/.test(String((d && d.gainLine) || ''))
    || sv.some((x) => x && x.included !== false && isMeasured(x.gain) && _roundedPlatform(x.platform));
}

function _spanWords(min, max) {
  if (!isMeasured(min)) return '';
  const lo = Number(min);
  const hi = isMeasured(max) ? Number(max) : lo;
  const d = (n) => n + (n === 1 ? ' day' : ' days');
  return lo === hi ? d(lo) : lo + '–' + d(hi);
}

const _MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 'Oct 4' from an ISO day (house short date); '' when not a date. */
function _shortDay(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return '';
  return _MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]);
}
/** A short date cell: 'Oct 4', dash when absent. */
function _dayCell(v) {
  const d = _shortDay(v);
  return d ? escapeHtml(d) : dash(null);
}
/** Wraps an already-escaped figure in the house tabular-number class. */
function _numSpan(html) { return '<span class="num">' + html + '</span>'; }

function _dateRange(from, to) {
  const a = _shortDay(from);
  const b = _shortDay(to);
  return a && b ? a + ' → ' + b : (b ? 'to ' + b : '');
}

function _tracksWords(t) {
  if (!t || !Number.isInteger(t.total) || t.total <= 0) return '';
  const n = Number.isInteger(t.measured) ? t.measured : (Number.isInteger(t.read) ? t.read : t.total);
  return n < t.total ? n + ' of ' + t.total + ' tracks' : '';
}

function _streamsCombinedGainRows(services) {
  return factTable([
    { key: 'label', label: 'Service', render: (v, row) => dash(v || (row && row.platform)) },
    { key: 'gain', label: 'Gained', align: 'end', render: (v, row) => (isMeasured(v)
      ? _numSpan((_roundedPlatform(row && row.platform) ? '\u2248\u2009' : '') + _signedNum(v))
      : '<span class="rpt-dash" aria-label="no gain measured">—</span>') },
    { key: 'spanMinDays', label: 'Over', render: (v, row) => {
      if (!row.included) return dash(row.excludedWhy || 'no comparable reading');
      const span = _spanWords(row.spanMinDays, row.spanMaxDays);
      const rate = isMeasured(row.perWeek) && !(Number(row.spanMinDays) === 7 && Number(row.spanMaxDays) === 7)
        ? ' (≈ ' + (Number(row.perWeek) > 0 ? '+' : Number(row.perWeek) < 0 ? '−' : '')
          + formatFullNumber(Math.abs(Math.round(Number(row.perWeek)))) + ' per 7 days)' : '';
      const tr = _tracksWords(row.tracks);
      return escapeHtml(span + rate + (tr ? ', ' + tr : ''));
    } },
    { key: 'fromDate', label: 'Dates', render: (v, row) => (row.included ? dash(_dateRange(row.fromDate, row.toDate)) : dash(null)) },
    { key: 'lifetime', label: 'Streams so far', align: 'end', render: (v) => _numSpan(num(v)) },
    { key: 'dataThrough', label: 'Through', render: (v) => _dayCell(v) },
  ], services, { noun: 'services' });
}

function _streamsCombined(data) {
  const d = data && typeof data === 'object' ? data : {};
  const services = Array.isArray(d.services) ? d.services.filter(Boolean) : [];
  const mode = d.mode === 'lifetime' ? 'lifetime' : 'gain';
  const pairs = [];
  if (mode === 'gain') {
    pairs.push({ label: 'Streams gained', html: isMeasured(d.gain) ? _numSpan((_gainRounded(d) ? '\u2248\u2009' : '') + _signedNum(d.gain)) : dash(null) });
  }
  pairs.push({ label: 'Streams in all', html: isMeasured(d.lifetime) ? _numSpan(num(d.lifetime)) : dash(null) });
  let out = factPairs(pairs);
  if (mode === 'gain') {
    out += d.gainLine
      ? '<p class="rpt-note">' + escapeHtml(String(d.gainLine)) + '.</p>'
      : printNote('No service has an earlier reading to compare yet, so no gain is stated.');
  }
  // Lifetime mode: the section headline already states this sentence, and the
  // pair above plus the Through column carry the figure and its dates.
  if (d.lifetimeLine && mode !== 'lifetime') out += '<p class="rpt-note">' + escapeHtml(String(d.lifetimeLine)) + '.</p>';
  if (!services.length) return out + printNote('No service breakdown was captured for this figure.');
  out += mode === 'gain'
    ? _streamsCombinedGainRows(services)
    : factTable([
      { key: 'label', label: 'Service', render: (v, row) => dash(v || (row && row.platform)) },
      { key: 'lifetime', label: 'Streams so far', align: 'end', render: (v) => _numSpan(num(v)) },
      { key: 'dataThrough', label: 'Through', render: (v, row) => (isMeasured(row.lifetime) ? _dayCell(v) : dash(row.excludedWhy || null)) },
    ], services, { noun: 'services' });
  const own = d.spotifyOwn7d;
  if (mode === 'gain' && own && isMeasured(own.value)) {
    out += '<p class="rpt-note">' + escapeHtml((own.label || 'Spotify’s own 7-day figure') + ': '
      + formatFullNumber(Number(own.value)) + (_shortDay(own.day) ? ', through ' + _shortDay(own.day) : '')
      + '. A cross-check only; it is not part of the combined figure.') + '</p>';
  }
  return out;
}

/**
 * `answer` — the ONE block the engine deliberately ships WITHOUT a figure.
 *
 * Its data carries `rerunRequired: true` and the question's family + chips, and
 * the engine's contract is explicit: the renderer must re-run it through
 * answer.js before printing. Until that re-run has happened the block prints
 * the QUESTION and states, in owner language, that its answer is re-run at
 * export — a visible gap rather than a silent one, exactly as designed, so it
 * can never degrade into a stale stored figure.
 *
 * `params` is ANALYST-SUPPLIED TEXT (the IPC audit's note) and is escaped like
 * any other user string, key and value alike.
 */
function _answer(data, block) {
  const d = data && typeof data === 'object' ? data : {};
  const answered = d.answer && typeof d.answer === 'object' ? d.answer : null;
  if (answered && answered.sentence) {
    return '<p class="rpt-answer-line">' + escapeHtml(String(answered.sentence)) + '</p>'
      + (answered.figure == null ? '' : '<p class="rpt-answer-figure">' + num(answered.figure) + '</p>');
  }
  const chips = renderParams(d.params);
  return '<p class="rpt-answer-q">' + dash((block && block.caption) || d.question) + '</p>'
    + chips
    + '<p class="rpt-note">This answer is re-run against the current captures when the report is made, '
    + 'so nothing here is a stored figure.</p>';
}

/**
 * renderParams(params) — the analyst's own chip values, printed as a strip.
 * Keys AND values are escaped; a non-scalar value is stringified through JSON
 * and escaped rather than being interpolated as an object.
 */
export function renderParams(params) {
  const p = (params && typeof params === 'object' && !Array.isArray(params)) ? params : null;
  if (!p) return '';
  const entries = Object.keys(p).filter((k) => p[k] != null && p[k] !== '');
  if (!entries.length) return '';
  return '<ul class="rpt-params">' + entries.map((k) => {
    const v = p[k];
    const text = (typeof v === 'object') ? JSON.stringify(v) : String(v);
    return '<li class="rpt-param">'
      + '<span class="rpt-param-k">' + escapeHtml(_humanKey(k)) + '</span>'
      + '<span class="rpt-param-v">' + escapeHtml(text) + '</span>'
      + '</li>';
  }).join('') + '</ul>';
}

function _colophonSources(data) {
  const d = data && typeof data === 'object' ? data : {};
  const sources = Array.isArray(d.sources) ? d.sources : [];
  const scopes = Array.isArray(d.scopes) ? d.scopes : [];
  const table = sources.length ? factTable([
    { key: 'label', label: 'Source', render: (v) => dash(v) },
    { key: 'tier', label: 'How exact', render: (v) => dash(v) },
    { key: 'capturedAt', label: 'Captured', render: (v) => isoDate(v) },
  ], sources) : printNote('No source was recorded for the figures above.');
  const scopeList = scopes.length
    ? '<ul class="rpt-scopes">' + scopes.map((s) => '<li>' + escapeHtml(String(s)) + '</li>').join('') + '</ul>'
    : '';
  return table + scopeList;
}

function _colophonMethods(data) {
  const d = data && typeof data === 'object' ? data : {};
  const list = (arr, render) => ((Array.isArray(arr) && arr.length)
    ? '<ul class="rpt-colo-list">' + arr.map(render).join('') + '</ul>' : '');

  return list(d.methods, (m) => '<li>' + escapeHtml(String(m)) + '</li>')
    + list(d.orientationTotals, (o) => '<li><span class="rpt-colo-k">'
      + dash(o && o.label) + '</span> ' + escapeHtml(String((o && o.why) || '')) + '</li>')
    + list(d.limits, (l) => '<li><span class="rpt-colo-k">' + dash(l && l.what) + '</span> '
      + ((l && l.counted != null && l.of != null)
        ? escapeHtml(String(l.counted) + ' of ' + String(l.of) + ' — ') : '')
      + escapeHtml(String((l && l.why) || '')) + '</li>')
    + list(d.stale, (s) => '<li><span class="rpt-colo-k">' + dash(s && s.what) + '</span> '
      + escapeHtml(String((s && s.why) || '')) + '</li>')
    + list(d.unavailable, (u) => '<li><span class="rpt-colo-k">' + dash(u && u.section) + '</span> '
      + escapeHtml(String((u && u.why) || '')) + '</li>');
}

/** A field name humanized for a printed label. Used only where the read model
 *  hands over an open key set (aggregates, saved-question chips). */
function _humanKey(key) {
  const s = String(key || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '—';
}

const RENDERERS = Object.freeze({
  'mover-list': _moverList,
  'surge-list': _surgeList,
  'signal-list': _signalList,
  timeline: _timeline,
  'dated-list': _datedList,
  'multi-line-chart': _multiLineChart,
  'ranked-bars': _rankedBars,
  table: _table,
  'release-detail': _releaseDetail,
  'geo-table': _geoTable,
  'geo-map': _geoMap,
  demographics: _demographics,
  'audience-orientation': _audienceOrientation,
  'comment-list': _commentList,
  'post-table': _postTable,
  'aggregate-strip': _aggregateStrip,
  funnel: _funnel,
  spend: _spend,
  'coverage-grid': _coverageGrid,
  'lineage-table': _lineageTable,
  'geo-movement': _geoMovement,
  'comment-depth': _commentDepth,
  'pitch-lifecycle': _pitchLifecycle,
  'source-mix-shift': _sourceMixShift,
  'post-trajectories': _postTrajectories,
  'release-source-mix': _releaseSourceMix,
  'share-led-content': _shareLedContent,
  'composed-comparison': _composedComparison,
  'repeat-commenters': _repeatCommenters,
  'pitch-platform-funnel': _pitchPlatformFunnel,
  'pitch-aging': _pitchAging,
  'pitch-by-song': _pitchBySong,
  'catalog-platform-splits': _catalogPlatformSplits,
  'streams-combined': _streamsCombined,
  answer: _answer,
  'colophon-sources': _colophonSources,
  'colophon-methods': _colophonMethods,
  note: (data) => printNote(data && data.why),
});

/** The block kinds this build can draw. Exported so the tests can assert the
 *  renderer covers everything the engine's serializers emit. */
export const BLOCK_KINDS = Object.freeze(Object.keys(RENDERERS));

/**
 * renderBlock(block) — ONE atomic `.rpt-block`: title, body, caption,
 * provenance. See this file's header for why the four are one element.
 */
export function renderBlock(block) {
  const b = block && typeof block === 'object' ? block : {};
  const fn = RENDERERS[b.kind];
  const body = fn
    ? fn(b.data, b)
    : printNote('This part of the report cannot be drawn in this build, so nothing is drawn in its place.');
  return '<section class="rpt-block" data-block-kind="' + escapeHtml(String(b.kind || 'unknown')) + '">'
    + (b.title ? '<h4 class="rpt-block-title">' + escapeHtml(String(b.title)) + '</h4>' : '')
    + '<div class="rpt-block-body">' + body + '</div>'
    + (b.caption ? '<p class="rpt-block-caption">' + escapeHtml(String(b.caption)) + '</p>' : '')
    + (b.provenance ? '<p class="rpt-block-prov">' + escapeHtml(String(b.provenance)) + '</p>' : '')
    + '</section>';
}
