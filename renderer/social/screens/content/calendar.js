// screens/content/calendar.js — U-33: CONTENT ▸ CALENDAR VIEW.
//
// CONTRACT: CONTENT-CALENDAR.html:405-446 (`#caldow` / `#calgrid` / `.cell`
// and every modifier), `calendarHTML()` :1736-1820, `dayFlag()` :1709-1714,
// `dayTitle()` :1715-1726, `marksHTML()` :1728-1734, the 6-row printed legend
// :1808-1815, rail level 1 `renderSideCal()` :1830-1900, rail level 2
// `renderRailDay()` :2029-2073 with `l2rowHTML()` :2010-2027 and the gap rows
// :2050-2061. Finish from `ELEVATED-APP.html:5073`+ (`contentCalendar`, the
// hatch pattern, the `CAL_FIRST`→`CAL_LAST` month pager).
//
// PURE. No DOM, no await, no window.api, no wall clock. Three renderers, all
// self-registered at import time — the pane through view.js's registry, rail
// levels 1 and 2 through rail.js's — so the chassis never imports a view
// module and the module DAG cannot cycle. Level 3 (one post) is NOT here: it
// is the ONE shared builder in post-detail.js, dispatched by rail.js.
//
// ─────────────────────────────────────────────────────────────────────────────
// WHAT THIS VIEW EXISTS FOR: FOUR KINDS OF EMPTY, NEVER ONE.
//
// A blank day cell is the single most dangerous pixel in this application. It
// can mean four completely different things, and collapsing them into "0" is
// the lie the whole screen is built to prevent:
//
//   (none) TRUE ZERO   a capture session ran on this day and brought back no
//                      posts. This is the only empty that is a measurement.
//   ◑ RECOVERED        no session ran on this day. Anything on it was picked
//                      up by a LATER session, so an empty cell here is not a
//                      zero — it is an unasked question.
//   ◌ NOT CAPTURED     the day is outside collected coverage (or below the
//                      run-history horizon — see D-05 in the adapter). The
//                      hatch. Absence here says nothing about the world.
//   ⊘ WITHHELD         the day precedes the oldest post the display cap kept.
//                      Posts may well exist; they are behind the cap.
//
// The state itself is computed in adapters/content-calendar-adapter.js
// (`dayState`), from the run feed + the coverage/sync bounds + the universe's
// own real cap denominator. This file only DRAWS it — and draws all four
// distinctly, per the register's A4 (never collapse to three).
//
// ─────────────────────────────────────────────────────────────────────────────
// RECORDED DEVIATIONS (L1)
//
//   D-U33-1  A FIFTH INTERNAL STATE, `unknown`, DRAWN AS THE FOURTH.
//            PORT-MAP §4 D-05: the activity feed is capped at 100 rows with no
//            date range, so below the oldest run it returns, this screen does
//            not know whether a session ran. The artifact's `rec` state
//            ASSERTS "no capture session ran on this day"; asserting that
//            below the horizon would be synthesis. Those days therefore render
//            the ◌ not-captured treatment with a reason that names the
//            horizon — never ◑, never a zero. The vocabulary the reader sees
//            is still exactly four.
//
//   D-U33-2  THE MONTH RANGE IS THE DATASET'S, NOT A LITERAL. The artifact
//            ships `CAL_FIRST`/`CAL_LAST` as baked data. Here the pager walks
//            `calendarBounds(coverage)` — oldest post/oldest run → newest
//            post/newest capture — and the month the calendar OPENS on is the
//            month of the dataset's own newest post (RUL-08: never Date.now).
//
//   D-U33-3  `.cell .more` (`:428`) IS DEAD IN THE ARTIFACT AND STAYS DEAD.
//            The map states it explicitly: density in a cell is bar height
//            plus platform marks, there is no numeric post-count badge and no
//            `+N more` chip, and overflow is reached by opening the day.
//
//   D-U33-4  THE RAIL NOTE PRINTS ABOVE THE BACK BUTTON AT LEVEL 2, not below
//            it as the artifact draws (`renderRailDay` :2065-2066). rail.js
//            (U-30's file) concatenates `note + fn(arg)` for every registered
//            level, so the ordering is the host's, not this view's, and
//            re-emitting the note here would print it twice. Cosmetic, logged
//            rather than silently absorbed; the fix is one line in U-30's
//            dispatcher and is handed to U-90.
//
//   D-U33-5  THE COVERAGE SEAM IS NOT WIRED YET, AND THE VIEW NO LONGER GOES
//            BLANK WAITING FOR IT. `attachCalendarCoverage` (the adapter's
//            declared one-line seam) is called from nowhere — the route loader
//            that would call it is `screens/content/handlers.js`, U-30's file,
//            outside this unit's writable list — so on the real data path the
//            universe arrives with `coverage: null`. The earlier fallback was a
//            fully EMPTY coverage, which threw away the POST bounds as well as
//            the capture ones; with no bounds there is no month, so the pane
//            rendered nothing but "there is no month to show yet" over a
//            workspace full of dated posts (verified: 0 day cells, 0 legend
//            rows). The fallback is now `coverageFromUniverse(vm)`: the post
//            half is read off `vm.win` / `total` / `shown` / `hidden` — real
//            figures over a real denominator — and ONLY the capture half stays
//            typed-absent, so every day inside the bounds reads ◌ with the
//            unreadable-capture-history sentence rather than a zero, a ◑, or a
//            blank screen. The seam itself is still handed to U-90; landing it
//            upgrades those ◌ days to real ◑/true-zero/⊘ readings and changes
//            nothing else.
//
//   CQ-U33-1 The account rows at rail level 1 carry `data-action="acct"`,
//            which U-30's handler TOGGLES rather than ISOLATES (the artifact's
//            own wording is "click to isolate this account"). The action is
//            U-30's; the row's title sentence here states what the control
//            actually does, so the copy cannot promise behaviour the handler
//            does not have.
// ─────────────────────────────────────────────────────────────────────────────

import { escapeHtml, platformGlyph, getPlatformMeta } from '../../lib.js';
import { exact } from '../../adapters/_shared/format.js';
import { contentDateLabel } from '../../adapters/content-adapter.js';
import {
  emptyCoverage, coverageFromUniverse, dayState, monthAdd, daysInMonth, mondayLead,
  isMonday, dayKey, calendarBounds, calendarMonths, defaultCalendarMonth,
  COVERAGE_UNREADABLE_REASON, RUN_FEED_LIMIT,
} from '../../adapters/content-calendar-adapter.js';
import { passPost, passPk } from './filters.js';
import { registerContentPane } from './view.js';
import { registerRailLevel } from './rail.js';
import { railBack, monthLabel, condense, clip } from './post-detail.js';
import { emptyState, stat, token, popPressAttrs, coverTile } from '../../components/kit/index.js';
import { coverSlot } from '../../cover-slots.js';
import { pickGroupCover } from '../../adapters/content-adapter.js';
import { titleOf } from './post-page.js';

const DOW = Object.freeze(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
const DOWFULL = Object.freeze(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
const MONN = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);

// A date the reader can read, or the honest clause that says the record has
// none. Every caller interpolates this into a TITLE attribute, so it is plain
// text and is escaped at the boundary like everything else.
function _d(iso) {
  return contentDateLabel(iso) || 'a date the record does not carry';
}

const _n = (v) => (Number.isFinite(Number(v)) ? exact(Number(v)) : '0');
const _plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// 1.9 Plan D, Content Task 17 (notes 34, 36). Every popover chip on this view
// is press-only (popPressAttrs: hover opens nothing). A state chip is a fact,
// so it is the kit token without an action; its reason stays in its title.
const _pop = (key) => popPressAttrs({ pop: key });
const TONE = Object.freeze({ ok: 'good', warn: 'warn', nc: 'neutral', fo: 'neutral' });
function _fact(kind, label, title) {
  const html = token({ label, tone: TONE[kind] || 'neutral' });
  return title ? html.replace('<span class="kit-token', `<span title="${escapeHtml(title)}" class="kit-token`) : html;
}
// The one chip that opens a card: a kit token pressed for the states card.
const _statesChip = () => token({ label: 'Three reading states', action: 'pop' })
  .replace(' aria-pressed="false"', _pop('states'));

// lib.js's PLATFORM_META shape is `{ name, short, hue }` — `name`, not
// `label`. (`screens/content/table.js:_platLabel` used to read `meta.label`,
// which is always undefined, so every Table platform cell printed the raw key;
// fixed in the W1c stack FIX pass — both readers now go through `meta.name`.)
function _platName(bp) {
  const meta = getPlatformMeta(String(bp || ''));
  return (meta && meta.name) ? meta.name : String(bp || '');
}

function _handle(vm, pk) {
  // vm.handles is display-ready from the adapter (_handleDisplay): the `@` is
  // part of the string only when the stored value is genuinely an @handle.
  const h = (vm && vm.handles) ? vm.handles[pk] : null;
  return h ? String(h) : '';
}

// D-U33-5: until the one-line coverage seam lands in U-30's route loader
// (`attachCalendarCoverage`, declared at the bottom of the adapter), the
// universe arrives with `coverage: null`. Falling back to a fully empty
// coverage there erased the POST bounds too — which the universe is carrying
// on `vm.win` — and a calendar with no bounds has no month, so the pane drew a
// permanent "there is no month to show yet" over a workspace full of dated
// posts. `coverageFromUniverse` keeps the half the record really does answer
// and leaves only the capture half typed-absent, so every day inside those
// bounds reads ◌ "capture history could not be read here" instead of a
// fabricated zero, a fabricated ◑, or nothing at all.
function _cov(vm) {
  if (vm && vm.coverage) return vm.coverage;
  if (vm) return coverageFromUniverse(vm, (vm.coverageReason) || COVERAGE_UNREADABLE_REASON);
  return emptyCoverage(COVERAGE_UNREADABLE_REASON);
}

// The `unknown` state has two honest causes, and they are different sentences:
// the D-05 run-history horizon (the feed answered, but only back to a date),
// and an unreadable feed (it did not answer at all).
function _unknownReason(cov) {
  if (cov && cov.runHorizon) {
    return `Run history on this screen reaches back only to ${_d(cov.runHorizon)} — the newest ${RUN_FEED_LIMIT} runs. `
      + 'Whether a capture session ran on this day cannot be read here, so it is not claimed either way.';
  }
  return (cov && cov.reason) || COVERAGE_UNREADABLE_REASON;
}

// Its short chip/row label, same two causes.
const _unknownLabel = (cov) => ((cov && cov.runHorizon) ? 'below the run horizon' : 'capture history not readable');

// The month the grid is showing: the cursor the pager writes, or the dataset's
// own newest month. Clamped into the pager's range so a stale cursor from an
// artist with a longer record cannot strand the reader off the end.
function _monthOf(fs, vm, ctx) {
  const cov = _cov(vm);
  const { first, last } = calendarBounds(cov);
  const cursor = (ctx && ctx.contentCalMonth) ? String(ctx.contentCalMonth) : null;
  const wanted = (cursor && /^\d{4}-\d{2}$/.test(cursor)) ? cursor : defaultCalendarMonth(cov);
  if (!wanted) return null;
  if (first && wanted < first) return first;
  if (last && wanted > last) return last;
  return wanted;
}

// ---------------------------------------------------------------------------
// THE MONTH INDEX. One pass over the universe per render: every post grouped
// by its publish day, split into "recorded" and "in view under the shared
// filter". A post with no publish date has no day and is in neither — it is
// not lost, the toolbar states how many there are.
// ---------------------------------------------------------------------------

function _indexMonth(fs, vm, key) {
  const all = Object.create(null);
  const list = Object.create(null);
  const posts = (vm && Array.isArray(vm.posts)) ? vm.posts : [];
  for (const p of posts) {
    const d = p && p.d ? String(p.d).slice(0, 10) : null;
    if (!d || d.slice(0, 7) !== key) continue;
    (all[d] || (all[d] = [])).push(p);
    if (passPost(fs, vm, p)) (list[d] || (list[d] = [])).push(p);
  }
  return { all, list };
}

// ---------------------------------------------------------------------------
// THE DAY FLAG — one corner glyph, and its verbatim sentence.
// ---------------------------------------------------------------------------

function _flag(f, cov) {
  if (f.state === 'withheld') {
    return { g: '⊘', t: `Posts before ${_d(cov.cappedBefore)} sit behind the display cap.` };
  }
  if (f.state === 'uncovered') {
    return {
      g: '◌',
      t: `Hatched cells sit outside collected post coverage — before ${_d(cov.oldestPost)} or after `
        + `${_d(cov.newestCap)}. Absence there says nothing.`,
    };
  }
  if (f.state === 'unknown') {
    return { g: '◌', t: _unknownReason(cov) };
  }
  if (f.state === 'recovered' && f.all > 0) {
    return {
      g: '◑',
      t: 'No capture session ran on this day. Posts here were recovered by a later session; an empty cell here is '
        + 'not a zero.',
    };
  }
  if (f.state === 'recovered') {
    return {
      g: '◌',
      t: 'No capture session ran on this day, and nothing was recovered for it later. This is not a zero.',
    };
  }
  return null;
}

// The cell's full sentence — the artifact's `dayTitle()`, branch for branch.
function _title(f, cov) {
  const d = _d(f.date);
  if (f.isFut) return `${d} — beyond the capture window. Nothing has been captured for this day.`;
  if (f.nocov) {
    if (f.capped) {
      return `${d} — Outside collected post coverage — the oldest post on the record is `
        + `${_d(cov.oldestPost)}. Absence here says nothing.`;
    }
    const flag = _flag(f, cov);
    return `${d} — ${flag ? flag.t : 'Outside collected post coverage. Absence here says nothing.'}`;
  }
  if (f.shown > 0) {
    return `${d} — ${_plural(f.shown, 'post')} in view`
      + (f.rec ? ' · recovered by a later session; none ran on this day' : ' · a session ran on this day');
  }
  if (f.hidden > 0) {
    return `${d} — ${_plural(f.hidden, 'post')} recorded, all hidden by the filter. This is a filter result, `
      + 'not an absence of data.';
  }
  if (f.ran) return `${d} — a capture session ran and returned no posts for this day. A true zero.`;
  return `${d} — no session ran on this day, and nothing was recovered for it later. Not a zero.`;
}

// One mark per platform posted on, with a count badge only when it is >1.
function _marks(list, size) {
  const by = Object.create(null);
  for (const p of list) by[p.bp] = (by[p.bp] || 0) + 1;
  return Object.keys(by)
    .sort((a, b) => (by[b] - by[a]) || a.localeCompare(b))
    .map((bp) => platformGlyph(bp, size)
      + (by[bp] > 1
        ? `<span class="mx" title="${escapeHtml(`${by[bp]} ${_platName(bp)} posts on this day`)}">${by[bp]}</span>`
        : ''))
    .join('');
}

// ---------------------------------------------------------------------------
// THE PANE — header + pager + state chips, the Monday-start grid, the printed
// 6-row legend.
// ---------------------------------------------------------------------------

function _monthStates(fs, vm, cov, key, shown, recorded) {
  const hidden = Math.max(0, recorded - shown);
  const capDaysInMonth = (cov.capDays || []).filter((d) => d.slice(0, 7) === key).length;
  const failDays = Object.keys(cov.capByDay || {})
    .filter((d) => d.slice(0, 7) === key && cov.capByDay[d].failed > 0).length;
  const out = [];

  if (capDaysInMonth) {
    out.push(_fact('ok', _plural(capDaysInMonth, 'capture session'), 'Days in this month a capture session actually ran on.'));
  } else if (!cov.sources.activity) {
    out.push(_fact('nc', '◌ capture history not readable', cov.reason || COVERAGE_UNREADABLE_REASON));
  } else if (cov.runsTruncated && cov.runHorizon && key < cov.runHorizon.slice(0, 7)) {
    out.push(_fact('nc', '◌ below the run-history horizon', `Run history on this screen reaches back only to `
      + `${_d(cov.runHorizon)}, the newest ${RUN_FEED_LIMIT} runs. This month sits below that horizon.`));
  } else {
    out.push(_fact('nc', '◌ no capture sessions', 'No capture session ran in this month. Anything on the record here was '
      + 'recovered by a later session.'));
  }

  if (failDays) {
    out.push(_fact('warn', `${failDays} with failed runs`, `${_plural(failDays, 'session')} in this month had at `
      + 'least one failed run.'));
  }
  if (cov.cappedBefore && key < cov.cappedBefore.slice(0, 7)) {
    out.push(_fact('fo', '⊘ posts held back by the display cap', `The record keeps the newest ${_n(cov.shown)} of `
      + `${_n(cov.total)} posts; this whole month falls outside that cap.`));
  } else if (cov.cappedBefore && key === cov.cappedBefore.slice(0, 7)) {
    out.push(_fact('fo', `⊘ before ${contentDateLabel(cov.cappedBefore) || ''} capped`, `Posts before ${_d(cov.cappedBefore)} sit behind the `
      + 'display cap.'));
  }
  if (hidden > 0) {
    out.push(_fact('fo', `⊘ ${hidden} filtered out`, 'This is a filter result, not an absence of data.'));
  }
  out.push(_statesChip());
  return out.join('');
}

// _chunk7 — groups a flat list of cell-HTML strings into ARIA `role="row"`
// week rows of (at most) 7. A trailing partial row (fewer than 7 cells) is
// legal in the ARIA grid pattern for a genuine trailing partial week — this
// deliberately does NOT invent a pad cell to round the last row back out to
// 7 (unlike the retired Timeline month-grid renderer, whose padding
// convention the a11y test guard used to pin before RUL-07 killed Timeline).
function _chunk7(list) {
  const rows = [];
  for (let i = 0; i < list.length; i += 7) rows.push(list.slice(i, i + 7));
  return rows;
}

// The 6-row printed legend, verbatim (`:1808-1815`).
function _legend(cov, maxd) {
  const rows = [
    {
      g: '▮', cls: '',
      t: `Bar height = posts in view that day. The tallest cell in this month carries ${maxd}.`,
      b: 'Bar height', s: ` = posts in view · max ${maxd}`,
    },
    {
      g: '◍', cls: '',
      t: 'One mark per platform, with the number of posts made on it that day.',
      b: 'Logo + number', s: ' = posts per platform',
    },
    {
      g: '▬', cls: '',
      t: 'Bottom edge = a capture session ran ON this day. Coverage is ground truth, so this edge ignores the '
        + 'filter chips.',
      b: 'Session ran', s: ' · bottom edge of the cell',
    },
    /* B152 (L11) — the failed-run mark gets its own legend row. It had none:
       the reader met a red bar with no entry to read it against, and the row
       above described it by COLOUR alone ("red = a run failed"), which is the
       exact thing §5 forbids a legend from doing. The row now names the STAMP
       the cell actually prints, so the legend and the cell say the same thing
       in the same vocabulary. */
    {
      g: '▬', cls: ' cn',
      t: 'A failed run inside that day\'s capture session: the bottom edge turns amber and striped — the stripe is '
        + 'there so the fact never rests on colour alone. Hover the cell or open the day for the counts.',
      b: 'Runs failed', s: ' · striped amber edge; counts on hover and in the day panel',
    },
    {
      g: '◌', cls: ' nc',
      t: `Hatched cells sit outside collected post coverage — before ${_d(cov.oldestPost)} or after `
        + `${_d(cov.newestCap)}. Absence there says nothing.`,
      b: 'Not captured', s: ' · absence says nothing',
    },
    {
      g: '◑', cls: ' fo',
      t: 'No capture session ran on this day. Posts here were recovered by a later session; an empty cell here is '
        + 'not a zero.',
      b: 'Recovered', s: ' · no session ran that day',
    },
    {
      g: '⊘', cls: ' fo',
      t: `Posts before ${_d(cov.cappedBefore)} sit behind the display cap.`,
      b: 'Withheld', s: ' · behind the display cap',
    },
  ];
  return `<div class="callegend">${rows.map((r) => `<div class="legrow" title="${escapeHtml(r.t)}">`
    + `<span class="gl${r.cls}">${r.g}</span>`
    + `<span><b>${escapeHtml(r.b)}</b>${escapeHtml(r.s)}</span></div>`).join('')}</div>`
    + '<div class="legendnote">Weeks start Monday · days are Central time · click a day to open it '
    + `<button type="button" class="ico" data-action="pop"${_pop('states')} `
    + 'aria-label="How to read the calendar states">ⓘ</button></div>';
}

export function renderContentCalendar(arg) {
  const { fs, vm, rail, ctx } = arg || {};
  if (!fs) return '';
  const cov = _cov(vm);
  const key = _monthOf(fs, vm, ctx);

  // Honest empty: no dated post and no capture bound anywhere means there is
  // no month to draw. Not a blank grid of zeroes — a stated absence.
  if (!key) {
    // Task 17 (note 43): one kit line, with the reason as its quiet note.
    return emptyState({
      line: 'There is no month to show yet.',
      note: 'No post here carries a publish date and no capture is on record, so there is no month to anchor on.',
    });
  }

  const { first, last } = calendarBounds(cov);
  const dim = daysInMonth(key);
  const lead = mondayLead(key);
  const { all, list } = _indexMonth(fs, vm, key);

  // The month's tallest day anchors the bar scale (`:1745-1751`).
  let maxd = 1;
  let shown = 0;
  let recorded = 0;
  for (let dd = 1; dd <= dim; dd += 1) {
    const d = dayKey(key, dd);
    const n = (list[d] || []).length;
    shown += n;
    recorded += (all[d] || []).length;
    if (n > maxd) maxd = n;
  }

  const prev = monthAdd(key, -1);
  const next = monthAdd(key, 1);
  const prevDis = !first || !prev || prev < first;
  const nextDis = !last || !next || next > last;

  const head = '<div id="content-calhead">'
    + `<button type="button" class="pg${prevDis ? ' dis' : ''}" data-action="calpg" data-dir="prev" `
    + `data-to="${escapeHtml(prev || key)}" title="Previous month"${prevDis ? ' aria-disabled="true"' : ''}>‹</button>`
    + `<span class="cm">${escapeHtml(monthLabel(key))}</span>`
    + `<button type="button" class="pg${nextDis ? ' dis' : ''}" data-action="calpg" data-dir="next" `
    + `data-to="${escapeHtml(next || key)}" title="Next month"${nextDis ? ' aria-disabled="true"' : ''}>›</button>`
    + `<span class="cstates">${_monthStates(fs, vm, cov, key, shown, recorded)}</span>`
    + '</div>';

  // aria-required-parent/aria-required-children: role="grid" must never take
  // a columnheader/gridcell as a direct child — every one sits inside a
  // role="row", and every row sits inside the grid via a role="rowgroup"
  // (one for the weekday header, one for the day-cell body). `.arow` is
  // `display: contents` (22-content-cal.css) so this ARIA-required wrapper
  // is invisible to the 7-column CSS Grid track — its real children are
  // still the grid's direct auto-placed items.
  const dow = '<div id="content-caldow" role="rowgroup"><div class="arow" role="row">'
    + DOW.map((d) => `<span role="columnheader">${d}</span>`).join('')
    + '</div></div>';

  const openDay = (rail && rail.level >= 2) ? rail.day : null;
  const cellList = [];
  // Leading pad cells (days borrowed from the prior month to align the
  // Monday-start grid) are not real calendar days — role="presentation",
  // never role="gridcell", and never a <div> (a nested block element here
  // would defeat the row-chunking regex the a11y guard relies on to isolate
  // one week's cells at a time).
  for (let i = 0; i < lead; i += 1) cellList.push('<span class="cell pad" role="presentation"></span>');
  for (let dd = 1; dd <= dim; dd += 1) {
    const date = dayKey(key, dd);
    const dayAll = all[date] || [];
    const dayList = list[date] || [];
    const f = dayState(cov, date, dayAll.length, dayList.length);

    const cls = ['cell'];
    if (isMonday(date)) cls.push('mon');
    if (f.isFut) cls.push('fut');
    else if (f.nocov) cls.push('nocov');
    else if (f.rec) cls.push('rec');
    // `.today` follows the DATASET's own newest date, never the wall clock.
    if (cov.newestPost && date === cov.newestPost) cls.push('today');
    const isOpen = openDay === date;
    if (isOpen) cls.push('open');

    const v = dayList.length;
    const fill = (!f.isFut && v > 0)
      ? `<span class="dfill" style="height:${(8 + (37 * (v / maxd))).toFixed(1)}%"></span>`
      : '';
    /* B152 (POLISH ITER-1, L11) · A COLOUR-ONLY, TITLE-ONLY SIGNAL.
       Measured before: the failed-run tick was a 114×3px bar whose ONLY
       difference from a clean run was `background: var(--bad)` and whose only
       explanation was a native `title` — no text, no glyph, no `aria-label`,
       and no row in the rail legend to read it against. All six ticks on the
       month carried `.fail`, so there was not even a clean sibling on screen
       for contrast. DESIGN-STANDARD §5 ("never colour-only: every colour
       signal pairs with a glyph or label") and §10 (the reason visible, not
       title-attribute-only).
       The failed tick now carries a mono failed/total stamp INSIDE the cell —
       "1/4" — so the fact survives greyscale, a colour-blind reader and a
       screenshot, and it is the ratio rather than a bare flag because the
       denominator is the thing the bare colour never said. A clean run keeps
       the unadorned bar: adding a stamp to every day would spend the cell's
       whole footprint on an operational footnote (§7, one primary focus). The
       tick is also announced (`aria-label`) instead of hover-only.
       The HUE is untouched here by design — the resting-colour demotion is
       L14's app-wide semantic-hue pass. */
    // 2026-09-24 optimize-16 (owner item 21) — THE STAMP IS RETIRED.
    // B152's in-cell "2/3" failed/total stamp printed on almost every day and
    // crowded the platform marks out of the cell. Run health is now the cell's
    // bottom-edge bar ONLY: plain for a clean session, amber AND striped when a
    // run failed — the stripe is the non-colour channel B152 asked for, so the
    // fact still survives greyscale. The counts moved to where there is room
    // for them: the bar's own label, the cell's tooltip, and the day panel
    // ("N/M failed" chip, `_dayStates`). Posts (the platform marks) are the
    // cell's content again.
    const tickTip = `Capture session · ${f.runs} runs · ${f.failed ? `${f.failed} failed` : '0 failed'}`;
    const tick = f.ran
      ? `<span class="captick${f.failed ? ' fail' : ''}" role="img"`
        + ` aria-label="${escapeHtml(tickTip)}" title="${escapeHtml(tickTip)}"></span>`
      : '';
    const runNote = f.ran ? ` · ${f.runs} capture run${f.runs === 1 ? '' : 's'}${f.failed ? `, ${f.failed} failed` : ''}` : '';
    const flag = _flag(f, cov);
    const flagHTML = flag ? `<span class="cap0" title="${escapeHtml(flag.t)}">${flag.g}</span>` : '';

    // A native <button> (never a <div>): E-10's arrow-key grid navigation
    // (app.js) relies on cells being real buttons so activation and Tab
    // order come free from the tag itself, and — like the pad span above —
    // a <div> here would break the row-chunking regex that isolates one
    // week's cells at a time.
    cellList.push(`<button type="button" class="${cls.join(' ')}" data-action="day" data-d="${escapeHtml(date)}"`
      + ` role="gridcell" tabindex="0" aria-expanded="${isOpen}"`
      + ` aria-label="${escapeHtml(contentDateLabel(date) || date)}"`
      + ` title="${escapeHtml(_title(f, cov) + runNote)}">`
      + fill
      + `<span class="dn">${dd}</span>`
      + flagHTML
      + `<span class="marks">${_marks(dayList, 13)}</span>`
      + tick
      + '</button>');
  }

  const slide = (ctx && (ctx.contentCalSlide === 'prev' || ctx.contentCalSlide === 'next'))
    ? ` data-slide="${ctx.contentCalSlide}"` : '';
  const bodyRows = _chunk7(cellList)
    .map((row) => `<div class="arow" role="row">${row.join('')}</div>`)
    .join('');

  // Task 17 (note 43): a month with no post on the record says so in one kit
  // line, with the one way out. The grid stays: it still says which kind of
  // empty each day is (a true zero, recovered, not captured, withheld).
  const newestKey = cov.newestPost ? String(cov.newestPost).slice(0, 7) : null;
  // CONTENT-WB I-1: a month whose posts sit behind the display cap is never
  // "No posts this month.": it says what its "posts held back" chip says
  // (_monthStates), with the way to read them in (Read older posts).
  const capKey = cov.cappedBefore ? String(cov.cappedBefore).slice(0, 7) : null;
  const heldBack = capKey != null && key <= capKey;
  const none = recorded === 0 && heldBack
    ? emptyState({
      line: key < capKey ? 'Posts held back by the display cap.' : `Posts before ${contentDateLabel(cov.cappedBefore) || _d(cov.cappedBefore)} held back by the display cap.`,
      note: key < capKey
        ? `The record keeps the newest ${_n(cov.shown)}${Number.isFinite(Number(cov.total)) && cov.total != null ? ` of ${_n(cov.total)}` : ''} posts; this whole month falls outside that cap.`
        : `Posts before ${_d(cov.cappedBefore)} sit behind the display cap.`,
      action: vm && vm.ok && !vm.complete ? { label: 'Read older posts', action: 'content-loadmore' } : null,
    })
    : recorded === 0
    ? emptyState({
      line: 'No posts this month.',
      action: newestKey && newestKey !== key
        ? { label: 'Go to the newest post', action: 'jump', dataAttrs: { month: newestKey, dir: newestKey < key ? 'prev' : 'next' } }
        : null,
    })
    : '';

  return `<div id="content-calwrap">${head}${none}`
    + `<div id="content-calgridwrap" role="grid" aria-label="${escapeHtml(`${monthLabel(key)} calendar`)}">`
    + dow
    // Task 17: a month change slides once (ctx.contentCalSlide is set by the
    // calpg / jump handler for that one paint only; 22-content-cal.css).
    + `<div id="content-calgrid" role="rowgroup"${slide}>${bodyRows}</div>`
    + '</div>'
    + _legend(cov, maxd)
    + '</div>';
}

// ---------------------------------------------------------------------------
// RAIL LEVEL 1 — the month summary.
// ---------------------------------------------------------------------------

function _frow(label, value, title) {
  return `<div class="frow"><span${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(label)}</span>`
    + `<span class="v">${value}</span></div>`;
}

const _faint = (text) => `<span class="vfaint">${escapeHtml(text)}</span>`;

function _accountRows(fs, vm, key) {
  const accounts = (vm && Array.isArray(vm.accounts)) ? vm.accounts : [];
  if (!accounts.length) {
    return '<div class="railabsent">No account is on the roster for this workspace, so there is nothing to break '
      + 'this month down by.</div>';
  }
  const aAll = Object.create(null);
  const aNow = Object.create(null);
  const posts = (vm && Array.isArray(vm.posts)) ? vm.posts : [];
  for (const p of posts) {
    if (!p.d || String(p.d).slice(0, 7) !== key) continue;
    aAll[p.pk] = (aAll[p.pk] || 0) + 1;
    if (passPost(fs, vm, p)) aNow[p.pk] = (aNow[p.pk] || 0) + 1;
  }
  const aMax = Math.max(1, ...accounts.map((pk) => aAll[pk] || 0));

  return accounts.map((pk) => {
    const total = aAll[pk] || 0;
    const now = aNow[pk] || 0;
    const off = !passPk(fs, vm, pk);
    const label = _handle(vm, pk) || pk;
    const title = `${label} · ${_plural(total, 'post')} in ${monthLabel(key)} · click to add or remove this `
      + 'account from the shared filter';
    return `<button type="button" class="acctrow${off ? ' off' : ''}" data-action="acct" `
      + `data-p="${escapeHtml(pk)}" title="${escapeHtml(title)}" aria-pressed="${!off}">`
      + platformGlyph(pk, 15)
      + `<span class="h">${escapeHtml(label)}</span>`
      + `<span class="n">${off ? _faint(String(total)) : escapeHtml(String(now))}</span>`
      + '<span class="acctbar">'
      + `<i class="ghost" style="--w:${(total / aMax).toFixed(3)}"></i>`
      + `<i class="fill" style="--w:${(now / aMax).toFixed(3)}"></i></span></button>`;
  }).join('');
}

function _monthRows(fs, vm, cov, key) {
  const months = calendarMonths(cov);
  if (!months.length) return '';
  const posts = (vm && Array.isArray(vm.posts)) ? vm.posts : [];
  const byMonthAll = Object.create(null);
  const byMonthNow = Object.create(null);
  for (const p of posts) {
    if (!p.d) continue;
    const k = String(p.d).slice(0, 7);
    byMonthAll[k] = (byMonthAll[k] || 0) + 1;
    if (passPost(fs, vm, p)) byMonthNow[k] = (byMonthNow[k] || 0) + 1;
  }
  const mmax = Math.max(1, ...months.map((k) => byMonthAll[k] || 0));

  return months.map((k) => {
    const total = byMonthAll[k] || 0;
    const now = byMonthNow[k] || 0;
    const caps = (cov.capDays || []).filter((d) => d.slice(0, 7) === k).length;
    let cp;
    if (caps) {
      cp = `<span class="cp has" title="${escapeHtml(`${_plural(caps, 'day')} in this month had a capture `
        + 'session.')}">${caps}</span>`;
    } else if (!cov.sources.activity) {
      cp = `<span class="cp" title="${escapeHtml(cov.reason || COVERAGE_UNREADABLE_REASON)}">◌</span>`;
    } else if (cov.runsTruncated && cov.runHorizon && k < cov.runHorizon.slice(0, 7)) {
      cp = `<span class="cp" title="${escapeHtml(`This month sits below the run-history horizon `
        + `(${_d(cov.runHorizon)}), so whether a session ran in it cannot be read here.`)}">◌</span>`;
    } else if (cov.oldestPost && cov.newestCap
      && k >= cov.oldestPost.slice(0, 7) && k <= cov.newestCap.slice(0, 7)) {
      cp = '<span class="cp rec" title="Posts are on the record for this month, but no capture session ran in it — '
        + 'a later session recovered them.">◑</span>';
    } else {
      cp = '<span class="cp" title="Outside collected post coverage — behind the display cap, or after the newest '
        + 'capture.">⊘</span>';
    }
    const short = `${MONN[Number(k.slice(5, 7)) - 1]} '${k.slice(2, 4)}`;
    return `<button type="button" class="mm${k === key ? ' on' : ''}" data-action="jump" `
      + `data-month="${escapeHtml(k)}" data-dir="${k < key ? 'prev' : 'next'}" title="${escapeHtml(`${monthLabel(k)} · ${_plural(total, 'post')} on the `
        + 'record')}" aria-pressed="${k === key}">`
      + `<span class="lab">${escapeHtml(short)}</span>`
      + '<span class="trk">'
      + `<i class="ghost" style="--w:${(total / mmax).toFixed(3)}"></i>`
      + `<i class="fill" style="--w:${(now / mmax).toFixed(3)}"></i></span>`
      + `<span class="n">${total ? escapeHtml(String(now)) : _faint('0')}</span>`
      + `${cp}</button>`;
  }).join('');
}

export function renderCalendarRailMonth(arg) {
  const { fs, vm, ctx } = arg || {};
  if (!fs) return '';
  const cov = _cov(vm);
  const key = _monthOf(fs, vm, ctx);
  if (!key) {
    return emptyState({ line: 'There is no month to summarise.' });
  }

  const dim = daysInMonth(key);
  const { all, list } = _indexMonth(fs, vm, key);

  let nCovered = 0;
  let nRec = 0;
  let nNocov = 0;
  let nUnknown = 0;
  let nFut = 0;
  let nDays = 0;
  let shown = 0;
  let recorded = 0;
  for (let dd = 1; dd <= dim; dd += 1) {
    const d = dayKey(key, dd);
    const nAll = (all[d] || []).length;
    const nNow = (list[d] || []).length;
    shown += nNow;
    recorded += nAll;
    const f = dayState(cov, d, nAll, nNow);
    if (f.isFut) nFut += 1;
    else if (f.state === 'unknown') nUnknown += 1;
    else if (f.nocov) nNocov += 1;
    else if (f.rec) nRec += 1;
    else nCovered += 1;
    if (nNow) nDays += 1;
  }

  // Task 17: the month's two counts are kit stats (K13), as the Table rail's
  // (Task 12a). They count this month's posts under the filters on screen,
  // not a reading, so they carry no number menu and no source card.
  const big = '<div class="ctnt-railstats">'
    + stat({ label: 'Posts in view', value: shown, format: _n, size: 'lg' })
    + (recorded !== shown ? stat({ label: 'Recorded', value: recorded, format: _n }) : '')
    + '</div>';

  const counts = '<div class="railcounts">'
    + _frow('Days with a post', escapeHtml(`${nDays} of ${dim}`))
    + _frow('Days a session ran',
      // eslint-disable-next-line no-nested-ternary
      nCovered
        ? escapeHtml(String(nCovered))
        : (cov.sources.activity ? _faint('◌ none') : _faint('◌ not readable')),
      cov.sources.activity
        ? 'Days a capture session actually ran on.'
        : (cov.reason || COVERAGE_UNREADABLE_REASON))
    + (nRec
      ? _frow('◑ No session that day', escapeHtml(String(nRec)),
        'No session ran on these days; anything on them was recovered later.')
      : '')
    + (nUnknown
      ? _frow(`◌ ${_unknownLabel(cov).charAt(0).toUpperCase()}${_unknownLabel(cov).slice(1)}`,
        escapeHtml(String(nUnknown)), _unknownReason(cov))
      : '')
    + (nNocov
      ? _frow('◌ Not covered', escapeHtml(String(nNocov)),
        'Outside collected post coverage. Absence says nothing.')
      : '')
    + (nFut
      ? _frow('Beyond the window', escapeHtml(String(nFut)), 'Beyond the capture window.')
      : '')
    + '</div>';

  const shortMon = `${MONN[Number(key.slice(5, 7)) - 1]} '${key.slice(2, 4)}`;

  return `<div class="sect">${escapeHtml(monthLabel(key))} `
    + `<button type="button" class="ico" data-action="pop"${_pop('basis')} `
    + 'aria-label="What these figures are computed from">ⓘ</button></div>'
    + big
    + counts
    + `<div class="sect">By account · ${escapeHtml(shortMon)} `
    + `<button type="button" class="ico" data-action="pop"${_pop('acct')} `
    + 'aria-label="How the account breakdown reads">ⓘ</button></div>'
    + _accountRows(fs, vm, key)
    + '<div class="sect">Months '
    + `<button type="button" class="ico" data-action="pop"${_pop('months')} `
    + 'aria-label="How the month list reads">ⓘ</button></div>'
    + `<div class="mmlist">${_monthRows(fs, vm, cov, key)}</div>`
    + '<div class="sect">Coverage</div>'
    + _frow('Oldest post on the record',
      cov.oldestPost ? escapeHtml(contentDateLabel(cov.oldestPost)) : _faint('◌ not captured'),
      cov.oldestPost ? null : 'No post in this workspace carries a publish date.')
    + _frow(cov.oldestCapIsFloor ? 'Live capture reaches back to' : 'Live capture begins',
      cov.oldestCap ? escapeHtml(contentDateLabel(cov.oldestCap)) : _faint('◌ not captured'),
      cov.oldestCapIsFloor
        ? `This is the oldest of the newest ${RUN_FEED_LIMIT} runs this screen can read, not the first session ever `
          + 'run. Older sessions may exist below that horizon.'
        : 'The first capture session on the record.')
    + _frow('Newest capture',
      cov.newestCap ? escapeHtml(contentDateLabel(cov.newestCap)) : _faint('◌ not captured'),
      cov.newestCap ? null : (cov.reason || COVERAGE_UNREADABLE_REASON))
    + '<div class="note">A day cell says which kind of empty it is. '
    + `<button type="button" class="ico" data-action="pop"${_pop('states')} `
    + 'aria-label="How to read the calendar states">ⓘ</button></div>';
}

// ---------------------------------------------------------------------------
// RAIL LEVEL 2 — one day, as a pickable list.
// ---------------------------------------------------------------------------

// The gap row. Same anatomy as post-detail.js's own (`:1910-1915`), so the two
// rail hosts never drift: a dashed pip in the rail gutter, one typed sentence.
function _gap(inner) {
  return '<div class="drow gap"><span class="rail" aria-hidden="true"><span class="pipwrap">'
    + '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">'
    + '<circle cx="9" cy="9" r="3.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 2"/>'
    + '</svg></span></span><span class="body"><span class="l2">'
    + inner
    + '</span></span></div>';
}

const _gapM = (title, text) => _gap(`<span class="m" title="${escapeHtml(title)}">${escapeHtml(text)}</span>`);

// CONTENT-LL item 3: a day row's cover goes through the same path the cards
// use: the media:cover answer (a `sa-cover://` reference) from the media
// cache, in a cover slot that repaints when the answer lands. A post's raw
// remote cover URL is never put in <img src> (the page's CSP blocks it). No
// cover, or none resolved yet: the kit's letter tile.
function _l2thumb(p, mediaCache, thumbTitle) {
  const src = p.cover ? pickGroupCover({ covers: [p.cover] }, mediaCache).src : null;
  if (src) return `<img class="th" src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async">`;
  return `<span class="thx" title="${escapeHtml(p.cover ? 'The cover is loading.' : thumbTitle)}">`
    + `${coverTile({ title: titleOf(p.caption), artworkUrl: null }, { box: 34 })}</span>`;
}

function _l2row(vm, p, open, stop, mediaCache) {
  const v = p.views;
  const l = p.likes;
  const hl = (v != null) ? { v: exact(v), k: 'views' } : ((l != null) ? { v: exact(l), k: 'likes' } : null);
  const cap = condense(p.caption, 64) || clip(p.caption, 64);
  const thumbTitle = p.hasMetrics
    ? 'A metrics capture reached this post, but no cover image was stored for it.'
    : 'No metrics capture has reached this post — no cover was stored.';
  // Task 17 (note 50): a row of the day's [data-list-keys] list. Enter opens
  // the post in the rail (data-action); Space opens Peek on it.
  const peekId = p.postId != null ? p.postId : p.id;
  return `<button type="button" class="l2row${open ? ' on' : ''}" data-action="railpost" `
    + `data-i="${escapeHtml(String(p.id))}" data-row="${escapeHtml(String(p.id))}" `
    + `data-peek-action="peek-open" data-peek-kind="post" data-peek-id="${escapeHtml(String(peekId))}" `
    + `tabindex="${stop ? '0' : '-1'}" title="${escapeHtml(clip(p.caption, 140))}" `
    + `aria-pressed="${!!open}">`
    // 2026-09-24 optimize-16 Perf N: a day's post list can run long; covers
    // load lazily like the grid and table.
    + (p.cover ? coverSlot(p.cover, () => _l2thumb(p, mediaCache, thumbTitle), mediaCache) : _l2thumb(p, mediaCache, thumbTitle))
    + '<span class="bd"><span class="l1">'
    + platformGlyph(p.bp, 13)
    + `<span class="hnd">${escapeHtml(_handle(vm, p.pk) || p.pk)}</span>`
    + (p.type ? `<span class="ty">${escapeHtml(p.type)}</span>` : '')
    + '</span>'
    + `<span class="cp">${escapeHtml(cap)}</span></span>`
    + '<span class="hl">'
    + (hl
      ? `<span class="v">${escapeHtml(hl.v)}</span><span class="k">${hl.k}</span>`
      : '<span class="v nd" title="No metrics capture has reached this post.">—</span>'
        + '<span class="k">no figures</span>')
    + '</span></button>';
}

function _dayStates(f, cov) {
  const out = [];
  if (f.isFut) {
    out.push(_fact('nc', `◌ after ${contentDateLabel(cov.newestPost) || 'the newest post'}`, 'Beyond the capture window.'));
  } else if (f.capped) {
    out.push(_fact('fo', '⊘ held back by the display cap', `The record keeps the newest ${_n(cov.shown)} of `
      + `${_n(cov.total)} posts.`));
  } else if (f.state === 'unknown') {
    out.push(_fact('nc', `◌ ${_unknownLabel(cov)} · absence says nothing`, _unknownReason(cov)));
  } else if (f.nocov) {
    out.push(_fact('nc', '◌ not covered · absence says nothing', cov.newestCap
      ? `No capture session has run since ${_d(cov.newestCap)}.`
      : (cov.reason || COVERAGE_UNREADABLE_REASON)));
  } else if (f.rec) {
    out.push(f.all > 0
      ? _fact('fo', '◑ recovered · no session ran', 'These posts are on the record, but no capture session ran on this '
        + 'day. A later session picked them up.')
      : _fact('nc', '◌ no session ran · not a zero', 'No capture session ran on this day, and nothing was recovered '
        + 'for it later.'));
  } else {
    out.push(_fact('ok', `${_plural(f.sessions, 'session')} · ${f.runs} runs`, 'A capture session ran on this day.'));
  }
  if (f.failed) out.push(_fact('warn', `${f.failed}/${f.runs} failed`, `${f.failed} of ${f.runs} runs failed.`));
  if (f.hidden > 0) out.push(_fact('fo', `⊘ ${f.hidden} filtered out`, 'This is a filter result, not an absence of data.'));
  return out.join('');
}

export function renderCalendarRailDay(arg) {
  const { fs, vm, rail, ctx } = arg || {};
  if (!fs || !rail || !rail.day) return '';
  const cov = _cov(vm);
  const date = String(rail.day).slice(0, 10);
  const key = date.slice(0, 7);
  const monthKey = _monthOf(fs, vm, ctx) || key;

  const posts = (vm && Array.isArray(vm.posts)) ? vm.posts : [];
  const dayAll = posts.filter((p) => p.d && String(p.d).slice(0, 10) === date);
  const dayList = dayAll.filter((p) => passPost(fs, vm, p));
  const f = dayState(cov, date, dayAll.length, dayList.length);

  let body = '';
  if (dayList.length) {
    const sorted = dayList.slice().sort((a, b) => a.bp.localeCompare(b.bp)
      || a.pk.localeCompare(b.pk) || (a.id - b.id));
    const stopAt = Math.max(0, sorted.findIndex((p) => rail.post === p.id));
    body += `<div class="ctnt-calday" id="content-calday" data-list-keys aria-label="${escapeHtml(`Posts on ${contentDateLabel(date) || date}`)}">`
      + sorted.map((p, i) => _l2row(vm, p, rail.post === p.id, i === stopAt, (ctx && ctx.mediaCache) || {})).join('')
      + '</div>';
    if (f.rec) {
      body += _gapM(
        'The posts above were recovered by a later session, so this day has no freshness of its own.',
        '◑ no session ran on this day · recovered later',
      );
    }
    if (f.state === 'unknown') {
      body += _gapM(
        _unknownReason(cov),
        `◌ ${_unknownLabel(cov)} · whether a session ran is not readable here`,
      );
    }
    if (f.hidden > 0) {
      body += _gapM(
        'This is a filter result, not an absence of data.',
        `⊘ ${f.hidden} more recorded · hidden by the filter`,
      );
    }
  } else if (f.isFut) {
    body += _gapM('Beyond the capture window. Nothing has been captured for this day.',
      '◌ beyond the window · nothing captured yet');
  } else if (f.capped) {
    body += _gapM(`The record keeps the newest ${_n(cov.shown)} of ${_n(cov.total)} posts.`,
      `⊘ before ${contentDateLabel(cov.cappedBefore) || 'the oldest kept post'} · held back by the display cap`);
  } else if (f.state === 'unknown') {
    body += _gapM(_unknownReason(cov), `◌ ${_unknownLabel(cov)} · absence says nothing`);
  } else if (f.nocov) {
    body += _gapM('Absence here says nothing about the world.', '◌ not covered · absence says nothing');
  } else if (f.hidden > 0) {
    body += _gapM('This is a filter result, not an absence of data.',
      `⊘ ${_plural(f.hidden, 'post')} recorded · all hidden by the filter`);
  } else if (f.ran) {
    body += _gapM('A session ran on this day and brought back no posts.',
      '0 posts · a session ran · a true zero');
  } else {
    body += _gapM('No session ran on this day, and nothing was recovered for it later.',
      '◌ no session ran · not a zero');
  }

  const dd = Number(date.slice(8, 10));
  const mm = Number(date.slice(5, 7));
  const dowIdx = new Date(`${date}T00:00:00Z`).getUTCDay();
  const dowName = Number.isFinite(dowIdx) ? DOWFULL[dowIdx] : '';

  return railBack(monthLabel(monthKey), 'Back to the month summary')
    + `<div class="dday">${dd} ${escapeHtml(MONN[mm - 1] || '')}</div>`
    + `<div class="dsub">${escapeHtml(dowName)} · ${escapeHtml(date.slice(0, 4))} · Central time</div>`
    + `<div class="dstates">${_dayStates(f, cov)}</div>`
    // Task 17: the day's counts on the kit stat, as level 1's.
    + '<div class="ctnt-railstats">'
    + stat({ label: 'Posts in view', value: dayList.length, format: _n })
    + (dayAll.length !== dayList.length ? stat({ label: 'Recorded', value: dayAll.length, format: _n }) : '')
    + '</div>'
    + body;
}

// ---------------------------------------------------------------------------
// SELF-REGISTRATION, at import time. Level 3 is post-detail.js's, dispatched
// by rail.js — this view deliberately registers only 1 and 2.
// ---------------------------------------------------------------------------

registerContentPane('calendar', renderContentCalendar);
registerRailLevel('calendar', 1, renderCalendarRailMonth);
registerRailLevel('calendar', 2, renderCalendarRailDay);
