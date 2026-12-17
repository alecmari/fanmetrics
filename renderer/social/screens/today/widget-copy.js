// screens/today/widget-copy.js — the board's plain-language layer
// (optimize-16 · U14, 2026-09-24).
//
// ONE PLACE for the words a reader needs to understand a widget at a glance,
// kept apart from the templates so no template's data logic is touched:
//
//   subtitleOf(tpl, cfg)  one sentence under the title: what the card shows.
//   fillHintOf(tpl)       what would make an empty/quiet card fill.
//   sizeName(size)        the Apple-style size name (S / M / L, Tall, Wide).
//   kindOf(tpl)           the gallery group (Streaming, Social, Findings,
//                         Tasks, Health) derived from the template's `cat`.
//   galleryGroups(tpls)   the gallery list, grouped by kind, in reading order.
//
// Pure. No DOM, no `window.api`, no wall clock. Every string here is a static
// literal; callers still escape on output because a template title or cfg
// value can reach the same markup.
//
// HONESTY: a subtitle says what the card SHOWS, never what the data currently
// says. A fill hint names a condition, never a promise of a number.

import { getWidget } from './board.js';

const SUBTITLES = Object.freeze({
  'account-card': 'One account’s followers and how they have changed.',
  countdown: 'Days left until a date you care about.',
  'explore-pin': 'A saved Explore question and its latest answer.',
  'goal-tracker': 'Progress toward a target you set, and whether you are on pace.',
  'latest-posts': 'Your newest posts and how they are doing.',
  'metric-chart': 'Follower growth over time for the accounts you pick.',
  milestones: 'Round numbers your songs and accounts have just passed.',
  'pinned-post': 'Posts you pinned, with how each one has changed.',
  'pinned-release': 'One release you pinned, with its streams over time.',
  'quiet-gainers': 'Songs growing faster than their usual pace.',
  release: 'The next release counting down, or days since the latest, with its figures.',
  'saved-investigations': 'Your saved Explore questions, ready to run again.',
  'streaming-snapshot': 'Total streams across your catalog and the latest change.',
  streams: 'Spotify’s own weekly plays, the usual week in words, and the last 12 weeks.',
  posts: 'Your newest or pinned posts, each with its own platform’s figure.',
  metric: 'One account’s metric — this week’s change against the usual week, or its total.',
  goal: 'A target you set for a captured metric — current, target, and how far along.',
  'saved-answer': 'An Ask pin, re-run against the current captures.',
  'desk-streams': 'Streams gained across services, with the span each covers.',
  'desk-capture': 'Sources that need a capture, and the next one to do.',
  'desk-needs': 'What is waiting on you, one row each.',
  'desk-coverage': 'How fresh each source is, artist by platform.',
  'desk-changed': 'Releases, posts and followers that moved this week, one row each.',
  'desk-unusual': 'Moves past their usual range this week, farthest first.',
  'desk-next': 'The next three things on the calendar, with the next show’s standing.',
  'desk-since': 'Followers, streams and listeners between your last two captures.',
  tasks: 'Your open Journal tasks, oldest due first.',
  'top-movers': 'The biggest changes across your releases.',
});

const FILL_HINTS = Object.freeze({
  'desk-streams': 'Fills once a service has been read on two different days.',
  'desk-capture': 'Fills once this week’s brief has been read.',
  'desk-needs': 'Fills once this week’s brief has been read.',
  'desk-coverage': 'Fills once this week’s brief has been read.',
  'desk-changed': 'Fills once a release or an account has been read on two different days.',
  'desk-unusual': 'Fills once this week’s brief has been read.',
  'desk-next': 'Fills once a show, release or press date is on the calendar.',
  'desk-since': 'Fills once this artist has been captured at two different times.',
  'account-card': 'Fills once this account has been captured on two different days.',
  countdown: 'Pick a date for it under Customize.',
  'explore-pin': 'Choose a saved Explore question for it under Customize.',
  'goal-tracker': 'Create a goal to start tracking it.',
  'latest-posts': 'Fills once posts have been captured.',
  'metric-chart': 'Fills once an account has been captured on two different days.',
  milestones: 'Fills when a song or account passes a round number.',
  'pinned-post': 'Choose posts for it under Customize.',
  'pinned-release': 'Choose a release for it under Customize.',
  'quiet-gainers': 'Fills when a song grows faster than its usual weekly pace.',
  release: 'Fills once this catalogue records a release date.',
  'saved-investigations': 'Save a question in Explore to see it here.',
  'streaming-snapshot': 'Fills once streaming totals are captured or imported.',
  streams: 'Fills once Spotify’s weekly plays are captured or imported.',
  posts: 'Fills once posts have been captured.',
  metric: 'Fills once an account has been captured on two different days.',
  goal: 'Create a goal to start tracking it.',
  'saved-answer': 'Pin an answer in Ask to see it here.',
  tasks: 'Add a task in the Journal to start the list.',
  'top-movers': 'Fills once two captures show a change.',
});

/** subtitleOf(tpl, cfg) → one plain sentence, or '' for an unknown template. */
export function subtitleOf(tpl, cfg) {
  // Top Movers reads accounts OR releases depending on its own knob (the same
  // knob `board.js sourceOf` reads), so its sentence follows the knob.
  if (tpl === 'top-movers' && cfg && (cfg.kind || cfg.scope) === 'accounts') {
    return 'The biggest changes across your accounts.';
  }
  if (Object.prototype.hasOwnProperty.call(SUBTITLES, tpl)) return SUBTITLES[tpl];
  const def = getWidget(tpl);
  return def && typeof def.sub === 'string' ? def.sub : '';
}

/** fillHintOf(tpl) → what would make this card fill, or ''. */
export function fillHintOf(tpl) {
  return Object.prototype.hasOwnProperty.call(FILL_HINTS, tpl) ? FILL_HINTS[tpl] : '';
}

// ── SIZES ───────────────────────────────────────────────────────────────────
//
// Apple's widget sizes are small / medium / large / extra large. This board's
// grammar has two extra SHAPES (a portrait `1x2` and the full-width `row`),
// which keep their own names rather than borrowing a letter that would claim
// a size order they do not have.
const SIZE_NAMES = Object.freeze({
  '1x1': { short: 'S', long: 'Small' },
  '2x1': { short: 'M', long: 'Medium' },
  '2x2': { short: 'L', long: 'Large' },
  '1x2': { short: 'Tall', long: 'Tall' },
  row: { short: 'Wide', long: 'Full width' },
});

/** sizeName(size, long) → the display name; unknown sizes print as given. */
export function sizeName(size, long) {
  const n = SIZE_NAMES[size];
  if (!n) return String(size == null ? '' : size);
  return long ? n.long : n.short;
}

// The picker's order: S, M, L first (the three a reader expects), then the
// two shapes. Never re-sorts a template's own legal list — it only orders it.
const PICKER_ORDER = Object.freeze(['1x1', '2x1', '2x2', '1x2', 'row']);

/** sizeChoices(def) → [{ size, short, long }] for the template's legal sizes. */
export function sizeChoices(def) {
  const legal = (def && Array.isArray(def.sizes)) ? def.sizes : [];
  const known = PICKER_ORDER.filter((s) => legal.indexOf(s) >= 0);
  const other = legal.filter((s) => PICKER_ORDER.indexOf(s) < 0);
  return known.concat(other).map((s) => ({ size: s, short: sizeName(s), long: sizeName(s, true) }));
}

// ── KINDS (the gallery's groups) ────────────────────────────────────────────
//
// Derived from each template's existing `cat`, so a new template lands in a
// group without anyone editing this file. An unmapped `cat` is grouped under
// "Other" rather than dropped: the gallery stays a complete catalogue.
export const KINDS = Object.freeze(['Streaming', 'Social', 'Findings', 'Tasks', 'Health', 'Other']);

const KIND_OF_CAT = Object.freeze({
  Catalog: 'Streaming',
  Social: 'Social',
  Accounts: 'Social',
  Findings: 'Findings',
  Actions: 'Tasks',
  Health: 'Health',
  Team: 'Health',
});

const KIND_ICON = Object.freeze({
  Streaming: 'headphones',
  Social: 'users',
  Findings: 'sparkles',
  Tasks: 'check',
  Health: 'shield',
  Other: 'grid',
});

/** kindOf(tpl) → one of KINDS. */
export function kindOf(tpl) {
  const def = getWidget(tpl);
  const k = def && KIND_OF_CAT[def.cat];
  return k || 'Other';
}

/** kindIcon(kind) → an icons.js glyph name. */
export function kindIcon(kind) { return KIND_ICON[kind] || KIND_ICON.Other; }

/**
 * galleryGroups(tpls) → [{ kind, tpls: [...] }] in KINDS order, empty groups
 * dropped. The order inside a group is the order the caller passed.
 */
export function galleryGroups(tpls) {
  const list = Array.isArray(tpls) ? tpls : [];
  return KINDS
    .map((kind) => ({ kind, tpls: list.filter((t) => kindOf(t) === kind) }))
    .filter((g) => g.tpls.length);
}
