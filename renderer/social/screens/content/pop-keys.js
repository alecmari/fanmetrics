// screens/content/pop-keys.js — U-30: Content's ⓘ registry.
//
// CONTRACT: CONTENT-CALENDAR.html:2255-2313 (`POPS`) plus the conditional
// `POPS.hid` built inside honestyChips() at :2320-2322, and the two
// table-control keys `thr` / `meta` the toolbar's own ⓘ point at
// (:2449 and the no-figures toggle).
//
// THIRTEEN KEYS, verified against the artifact's own emitters:
//   cap · cov · states · basis · eng · win · acct · months · persona · utc ·
//   hid · thr · meta
//
// The artifact's framing, above POPS:
//     "Honesty caveats — ≤6-word chips, full wording one hover away."
//
// Registered ONCE, at import time, through U-10's registry door. Duplicate
// registration THROWS there by design, so this module must be imported by
// exactly one place (screens/content/index.js).
//
// EVERY NUMBER IN EVERY BODY BELOW IS READ FROM THE VM. Where the VM cannot
// answer, the sentence says so and names what is missing — it never carries
// the artifact's demo figure across (L2).
//
// W1c FIX (finding 3). The three coverage keys (`cov`, `states`, `months`)
// used to print an UNCONDITIONAL absence sentence blaming the removed
// `v2:calendar:load` channel. Capture-session coverage is read from
// `window.api.activity.load` (PORT-MAP §4 D-04) and is now wired, so each of
// those bodies asks the live coverage object first and prints the absent form
// only when it genuinely could not be assembled — quoting that object's own
// reason. A typed absence has to name a cause that is literally true.

import { registerPopKeys, popHead, popBody, popList } from '../../components/popover-content.js';
import { coverageLegendHTML } from '../../components/absence.js';
import { COVERAGE_ABSENT_REASON, contentDateLabel, CONTENT_TYPE_CATS } from '../../adapters/content-adapter.js';
import { exact } from '../../adapters/_shared/format.js';
import { filtering, visiblePosts, activeCount } from './filters.js';

// The popover context this screen sets (handlers.js → setPopoverContext).
const _fs = (ctx) => (ctx && ctx.fs) || null;
const _vm = (ctx) => (ctx && ctx.vm) || null;

const n = (v) => exact(v) || '0';

// A key whose subject does not exist yet returns '' — U-10's contract: an
// empty body opens NOTHING, because "no detail available" would be a claim
// about a surface that has nothing to say.
function _needVm(ctx) {
  const vm = _vm(ctx);
  return (vm && vm.ok) ? vm : null;
}

// W1c FIX (finding 3). Capture-session coverage IS readable now (D-04's run
// feed, wired at handlers.js's route loader), so these bodies may no longer
// state a flat absence. Returns the live reason coverage cannot be quoted, or
// null when it can — and the reason quoted is the one the coverage object
// itself carries, never a constant standing in for a cause it does not have.
function _covUnread(ctx) {
  const vm = _vm(ctx);
  const cov = vm ? vm.coverage : null;
  if (cov && cov.ok) return null;
  return (cov && cov.reason) || (vm && vm.coverageReason) || COVERAGE_ABSENT_REASON;
}

const ENTRIES = {
  // ── ⊘ display cap ───────────────────────────────────────────────────────
  cap: (_rest, ctx) => {
    const vm = _needVm(ctx);
    if (!vm) return '';
    if (vm.hidden == null) {
      return popHead('⊘ Display cap')
        + popBody('This screen holds the newest ' + n(vm.shown) + ' posts on the record. The read model did not return a '
          + 'total for the whole record, so how many sit behind that cap is not countable here.')
        + popBody('A gap in what is DISPLAYED is not a gap in what was collected — but this screen cannot say how large it is, '
          + 'so it does not guess.');
    }
    const oldest = vm.win ? contentDateLabel(vm.win.from) : null;
    if (vm.hidden === 0) {
      return popHead('✓ Every post loaded')
        + popBody(`All ${n(vm.total)} posts on the record are loaded on this page, so every count here covers the whole record.`);
    }
    return popHead('⊘ Older posts not loaded')
      + popBody(`${n(vm.hidden)} of ${n(vm.total)} posts on the record are not loaded on this page yet.`)
      + popBody('This screen holds the newest ' + n(vm.shown) + '; "Load more" in the toolbar brings in the next page. '
        + 'Counts and filters cover the loaded posts only. '
        + (oldest ? `Nothing before ${oldest} is a gap in what was collected — it is a gap in what is loaded.`
          : 'What is missing is a gap in what is loaded, not a gap in what was collected.'));
  },

  // ── ◌ capture coverage — readable, or the typed absent state, named ──────
  cov: (_rest, ctx) => {
    const why = _covUnread(ctx);
    if (why) {
      return popHead('◌ Coverage')
        + popBody(why)
        + popBody('Until it is, this screen answers "was this post published on this day" and never '
          + '"did a capture session run on this day". The two are different questions and only one of them is '
          + 'readable here.');
    }
    return popHead('◌ Coverage')
      + popBody('Which days a capture session actually ran is read from the capture-run feed, so this screen answers '
        + 'the two questions apart: was a post published on this day, and did a session run on it.')
      + popBody('Only a day a session ran on can hold a true zero. A day with no session behind it is marked as such, '
        + 'and a day below the run feed’s own horizon is marked unknown rather than guessed at.');
  },

  // ── the coverage vocabulary, documented without collapsing it (A4) ───────
  states: (_rest, ctx) => {
    const why = _covUnread(ctx);
    return popHead('The reading states')
      + popBody('A day cell says which kind of empty it is, as they are not the same thing. '
        + 'Coverage is answered per day: did a session actually run on that day?')
      + coverageLegendHTML({ surface: 'calendar', printed: false, note: true })
      + (why ? popBody(why) : '');
  },

  // ── one universe, three projections ─────────────────────────────────────
  basis: (_rest, ctx) => {
    const vm = _needVm(ctx);
    if (!vm) return '';
    const span = vm.win
      ? `, ${contentDateLabel(vm.win.from)} → ${contentDateLabel(vm.win.to)}, across ${n(vm.postDays)} days`
      : ', none of which carries a publish date';
    return popHead('One universe, three projections')
      + popBody(`This screen holds ONE collection of ${n(vm.posts.length)} posts${span}. `
        + 'The filter chips are applied to it once, and all three views project the result.')
      + popList([
        { glyph: '▦', strong: 'Calendar', text: 'marks every post in view on its UTC day.' },
        { glyph: '▤', strong: 'Table', text: 'gives every post in view a row.' },
        { glyph: '▣', strong: 'Posts', text: `can only card an upload a cover was stored for — ${n(vm.withCover)} of ${n(vm.posts.length)}. `
          + `A deeper capture reached ${n(vm.withMetrics)}`
          + (vm.figuresNoCover
            ? `, and ${n(vm.figuresNoCover)} of those carry figures with no stored cover — real numbers in Table and Calendar, no card`
            : '')
          + '; the rest are on the record with their date, account and caption only.' },
      ])
      + popBody('So the card rail is a strict subset and always states its own share of the same total. '
        + 'No view counts a post the others do not.');
  },

  // ── engagement ──────────────────────────────────────────────────────────
  eng: (_rest, ctx) => {
    const vm = _needVm(ctx);
    if (!vm) return '';
    const withM = vm.posts.filter((p) => p.hasMetrics);
    const noViews = withM.filter((p) => p.views == null).length;
    const zeroViews = withM.filter((p) => p.views === 0).length;
    return popHead('Engagement rate')
      + popBody('(likes + comments) ÷ views, computed on one upload\'s own figures and never across platforms.')
      + popBody('It renders only when all three exist and views is a usable denominator. '
        + `Of ${n(vm.posts.length)} posts, ${n(withM.length)} carry figures at all; of those, `
        + `${n(noViews)} returned no view count and ${n(zeroViews)} captured views as 0, which is a real zero but not a denominator. `
        + 'Every other row is a post no metrics capture has reached.')
      + popBody('All of them show a dash. A dash is a missing capture, not a zero, so sorting sinks them below every '
        + 'real value whichever way the arrow points.');
  },

  // ── the publish-date window ─────────────────────────────────────────────
  win: (_rest, ctx) => {
    const vm = _needVm(ctx);
    if (!vm) return '';
    const anchorLabel = vm.anchor ? contentDateLabel(vm.anchor) : null;
    const head = popHead('Window');
    const lead = anchorLabel
      ? popBody(`A publish-date window, anchored to the dataset's own newest date — ${anchorLabel} — and never to the `
        + 'machine clock, so these windows mean the same thing on any day this screen is opened.')
      : popBody('A publish-date window is anchored to the dataset\'s own newest date, never to the machine clock. '
        + 'No post on the record carries a publish date, so there is nothing to anchor to and the dated options are '
        + 'disabled rather than silently meaning "all".');
    const rows = (vm.windows || []).map((w) => ({
      glyph: w.from ? '▤' : '▦',
      strong: w.lab,
      text: w.desc + (w.from && anchorLabel ? ` (${contentDateLabel(w.from)} → ${anchorLabel})` : ''),
    }));
    return head + lead + popList(rows)
      + popBody('It governs all three views at once. Months outside the window still render their coverage in the '
        + 'calendar — a month you have narrowed past is not a month with no record.');
  },

  // ── the rail's by-account bars ──────────────────────────────────────────
  acct: () => popHead('By account')
    + popBody('Grey bar = every post this account has on the record for what is open. '
      + 'Accent bar = what the filter is showing.')
    + popBody('Click a row to isolate that account — it drives the same filter as the Account menu in the toolbar.'),

  // ── the rail's months mini-bars ─────────────────────────────────────────
  months: (_rest, ctx) => {
    const why = _covUnread(ctx);
    return popHead('Months')
      + popBody('Grey bar = every post recorded that month. Accent bar = what the current filter shows.')
      + popBody(why
        ? `The right column would name how many days that month a capture session ran on. ${why}`
        : 'The right column names how many days that month a capture session actually ran on, read from the '
          + 'capture-run feed.');
  },

  // ── personas ────────────────────────────────────────────────────────────
  persona: (_rest, ctx) => {
    const vm = _needVm(ctx);
    if (!vm) return '';
    if (!vm.personasAvailable) {
      return popHead('Personas')
        + popBody('No persona has been created for this workspace yet, so there is nothing to scope by. '
          + 'A persona is a named group of platform accounts — one artist can run several.')
        + popBody('Personas are a SOCIAL-ONLY layer: they scope posts, platform cards and trends. '
          + 'Streaming and releases stay artist-level and are never scoped by one.');
    }
    const names = vm.personas.map((p) => p.name).filter(Boolean);
    return popHead('Personas')
      + popBody(`This workspace carries ${n(vm.personas.length)} persona${vm.personas.length === 1 ? '' : 's'}`
        + (names.length ? ` — ${names.join(' and ')}` : '') + '. '
        + 'Each is a real assignment of platform accounts, read from the personas read model, not inferred from a handle.')
      + popBody('Personas are a SOCIAL-ONLY layer: they scope posts, platform cards and trends. '
        + 'Streaming and releases stay artist-level and are never scoped by one.');
  },

  // ── dates ───────────────────────────────────────────────────────────────
  utc: () => popHead('Dates')
    + popBody('Every date on this screen is UTC, read from the record\'s own date strings.')
    + popBody('The calendar week starts Monday. Nothing here reads the machine clock, so the grid is the same on any '
      + 'day you open it.'),

  // ── the conditional filtered chip ───────────────────────────────────────
  hid: (_rest, ctx) => {
    const vm = _needVm(ctx);
    const fs = _fs(ctx);
    if (!vm || !fs || !filtering(fs)) return '';
    const hid = vm.posts.length - visiblePosts(fs, vm).length;
    return popHead('⊘ Filtered')
      + popBody(`${n(hid)} of ${n(vm.posts.length)} posts are hidden by the current chips, in every view at once.`)
      + popBody('This is a filter result, not an absence of data. '
        + `Clear · ${n(activeCount(fs))} active restores every default, in all three views at once.`);
  },

  // ── the table's threshold ladder ────────────────────────────────────────
  thr: () => popHead('Threshold')
    + popBody('Keep only posts whose captured figure is at least the step you pick. '
      + 'Posts with no such figure captured are excluded and counted separately.')
    + popBody('An unmeasured post is not a failing post. It is a post no capture has reached, so this control has '
      + 'nothing to compare — which is why those two numbers are reported apart and never summed.'),

  // ── the table's no-figures toggle ───────────────────────────────────────
  meta: () => popHead('Posts with no figures')
    + popBody('Some posts are on the record from the post extract with their date, account and caption, and no '
      + 'capture has reached them with figures.')
    + popBody('Hiding them changes this table\'s result only. The posts stay on the record, stay in the toolbar '
      + 'total, and stay marked on their day in the calendar.'),
};

// 2026-09-24 optimize-16 (owner item 15) — THE ONE ⓘ NEXT TO THE COUNT.
// The display-cap, coverage and hidden-by-filter chips no longer take a row
// of their own; this key composes their three bodies VERBATIM, in the same
// order the chips used to sit, so no sentence was lost in the move. The `cap`
// / `cov` / `hid` keys stay registered on their own (the calendar and older
// emitters still open them directly).
ENTRIES.scope = (rest, ctx) => {
  const parts = [ENTRIES.cap(rest, ctx), ENTRIES.cov(rest, ctx), ENTRIES.hid(rest, ctx)].filter(Boolean);
  return parts.join('');
};

// 2026-09-24 optimize-16 (owner item 17) — what each post-type chip holds.
ENTRIES.ptype = (_rest, ctx) => {
  const vm = _needVm(ctx);
  const have = vm && Array.isArray(vm.cats) ? vm.cats : [];
  const rows = CONTENT_TYPE_CATS.filter((c) => have.includes(c.id))
    .map((c) => ({ glyph: '▪', strong: c.lab, text: c.desc }));
  if (!rows.length) return '';
  return popHead('Post types')
    + popBody('Each post is placed in one category from the type the platform reported. '
      + '"Videos" is every video that is not short-form — not only YouTube. The platforms do not report '
      + 'long-form versus short outside YouTube, so there is no separate long-form filter.')
    + popList(rows)
    + popBody('An untyped TikTok counts as short-form, an untyped YouTube post as a video, an untyped audio-platform '
      + 'post as a track, and any other untyped post as a post.');
};

// The count the density reconcile checks against: 15.
export const CONTENT_POP_KEYS = Object.freeze(Object.keys(ENTRIES));

export const unregisterContentPopKeys = registerPopKeys(ENTRIES);
