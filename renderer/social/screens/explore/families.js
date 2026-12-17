// screens/explore/families.js — U-50: THE QUESTION-GRAMMAR REGISTRY, AND ONLY
// THAT.
//
// Ported from EXPLORE-REFINED.html:493-594 (`PARAMS`, `GEO_SONGS`, `CHIPS`,
// `INV`, `variantCount`, `sentence`) — the registry half. No HTML, no DOM, no
// `window.api`, no `await`, no wall clock, no import-time side effect. The
// five families' ANALYSES are U-51 (growth · outliers · crossplat) and U-52
// (timing · geo); the evidence rail + Audience segment are U-53. This file is
// the vocabulary all four share, so a family's question can never be spelled
// two ways.
//
// THE ONE RULE THAT MADE THIS FILE NECESSARY (map §U-50): `variantCount()`
// multiplies the NON-DISABLED option counts, and the family menu's footer
// prints the sum verbatim. **That number is a live claim about the build and
// must be computed, never typed.** Disabling an option must move it.
//
// Imports `lib.js` only (escapeHtml is NOT used here — this module returns
// data, never markup).

/**
 * The five families' default chip values (EXPLORE-REFINED.html:496-502
 * `PARAMS`, verbatim).
 *
 * `geo.song` is deliberately `null` rather than the artifact's baked
 * `'daydreamer'`: the artifact is a static demo with one hand-captured
 * sample, and §4 D-07 records that per-song geography HAS NO COLLECTOR. A
 * baked song id would be a literal datum (L2). The song chip resolves its
 * options from the VM, and each is enabled only when the store really holds a
 * captured geography window for it (S9 · U5) — every other one is disabled
 * with its own reason. See `CHIPS.geo.song` below.
 */
export const DEFAULT_PARAMS = Object.freeze({
  growth: Object.freeze({ win: '90', rank: 'gained' }),
  outliers: Object.freeze({ thr: '3', dir: 'above' }),
  crossplat: Object.freeze({ metric: 'views' }),
  // REBUILT 2026-08-27 (owner directive §10.6h). The old {lag, src} chips
  // belonged to a question asked in the wrong direction — it started from
  // pre-picked posts. A saved investigation carrying the old params still
  // resolves: families/timing.js guards every chip read and falls through to
  // these defaults rather than throwing.
  timing: Object.freeze({ metric: 'listeners', sens: 'balanced' }),
  geo: Object.freeze({ song: null }),
  // S9 · U3 — release lift. `release` is null for the same reason `geo.song`
  // is: a baked release id would be a literal datum (L2), and a release chosen
  // FOR the reader answers a question nobody asked. The options come from the
  // workspace's own catalog (`dynamic: 'releases'`).
  lift: Object.freeze({ release: null, win: '14' }),
  // S9 · U4 — the four roster-growth families.
  surges: Object.freeze({ scope: 'all' }),
  trajectories: Object.freeze({ days: '7' }),
  // 2026-09-24 optimize-16 (U17) — `milestones` is CUT (the audit's verdict:
  // it read hand-typed markers while Today's milestone-ladder detector already
  // computes real crossings). A saved record naming it is redirected — see
  // RETIRED_FAMILY_REDIRECTS below.
  pitching: Object.freeze({ view: 'roi' }),
  // U15 (2026-09-24 optimize-16) — launch curves (families/launch.js).
  launch: Object.freeze({ weeks: '12' }),
});

/** A fresh, mutable copy of the defaults — the shape `state.exploreParams` holds. */
export function defaultParams() {
  const out = {};
  for (const id of Object.keys(DEFAULT_PARAMS)) out[id] = { ...DEFAULT_PARAMS[id] };
  return out;
}

const WIN_LABELS = Object.freeze({
  30: '30 days', 90: '90 days', 180: '180 days', 365: '12 months',
});

/**
 * The chip parameter registry (EXPLORE-REFINED.html:504-521 `CHIPS`).
 *
 * Per param: `opts` (the option values), `label(v)` (the display word),
 * optional `dis(v, songs)` (is this option disabled) and `note(v, songs)`
 * (the reason, which a disabled option ALWAYS carries — components/chips.js
 * refuses to emit a disabled chip with no reason).
 *
 * `dynamic: 'songs'` marks the one param whose option list is not a closed
 * literal set: it comes from the workspace's own releases, fed by
 * `explore-adapter.js`'s `loadExploreSongsVM` (the real release catalog, every
 * entry's `ok` derived from whether `release_geo` actually holds a captured
 * window for it — S9 · U5; it used to be a hard-coded false) and
 * threaded in as `opts.songs`. With the catalog unread the list is EMPTY, and
 * an empty option list is an honest state, not a bug — but it is NOT the
 * state §4 D-07 rules for, which is real options each disabled with its own
 * reason.
 */
export const CHIPS = Object.freeze({
  growth: Object.freeze({
    win: Object.freeze({ opts: Object.freeze(['30', '90', '180', '365']), label: (v) => WIN_LABELS[v] || v }),
    rank: Object.freeze({ opts: Object.freeze(['gained', 'pct']), label: (v) => (v === 'gained' ? 'streams gained' : '% growth') }),
  }),
  outliers: Object.freeze({
    thr: Object.freeze({ opts: Object.freeze(['2', '3', '5']), label: (v) => v + '×' }),
    dir: Object.freeze({ opts: Object.freeze(['above', 'below']), label: (v) => v }),
  }),
  crossplat: Object.freeze({
    metric: Object.freeze({ opts: Object.freeze(['views', 'likes', 'comments', 'engagement']), label: (v) => v }),
  }),
  timing: Object.freeze({
    metric: Object.freeze({
      opts: Object.freeze(['listeners', 'streams']),
      label: (v) => (v === 'streams' ? 'catalog streams' : 'Spotify monthly listeners'),
    }),
    // The owner asked for the sensitivity to be a COARSE, VISIBLE control
    // rather than a hidden threshold — "not overly sensitive, but also not
    // overly unsensitive" — so it is a chip in the question sentence itself,
    // where it cannot be forgotten about.
    sens: Object.freeze({
      opts: Object.freeze(['strict', 'balanced', 'exploratory']),
      label: (v) => (v === 'strict' ? 'only the strongest'
        : v === 'exploratory' ? 'everything worth a look' : 'the usual setting'),
      note: 'Widening this shows more candidates. It never makes one look stronger.',
    }),
  }),
  geo: Object.freeze({
    song: Object.freeze({
      opts: Object.freeze([]),
      dynamic: 'songs',
      // S9 · U5 (live-QA 1) — the noun the SENTENCE prints when this slot has
      // no value. It lives in the registry, beside the options it names, so a
      // new dynamic chip declares its own word rather than question-bar.js
      // growing a switch that has to be remembered.
      gapNoun: 'no song',
      label: (v, songs) => {
        const hit = (songs || []).filter((s) => s.id === v)[0];
        return hit ? hit.title : v;
      },
      // §4 D-07 as amended by S9 §2.2: there is still no PASSIVE per-song
      // geography collector, but hand-captured Apple Music windows do land in
      // `release_geo`. `ok` is therefore the store's own answer for THIS
      // artist — a song with a captured window is selectable, every other is
      // disabled with its own reason. Nothing here can set `ok` true by
      // itself; the adapter derives it from the geo read (S9 · U5).
      dis: (v, songs) => {
        const hit = (songs || []).filter((s) => s.id === v)[0];
        return !(hit && hit.ok === true);
      },
      note: (v, songs) => {
        const hit = (songs || []).filter((s) => s.id === v)[0];
        // S9 · U5 — THREE states, not two. `why` is set by the adapter when the
        // geography read itself did not land: "we could not look" and "we
        // looked and there is none" are different facts and A5 forbids merging
        // two typed reasons into one sentence.
        if (hit && hit.why) return String(hit.why);
        // Verbatim from EXPLORE-REFINED.html:527 (`'captured'` / `'no capture yet'`).
        // An earlier draft reworded the disabled note to 'no geography capture';
        // that was an unlogged copy change, and L1 says port the string as drawn.
        return hit && hit.ok === true ? 'captured' : 'no capture yet';
      },
    }),
  }),
  // S9 · U3 — release lift (§2.7). Two chips: WHICH release, and how wide a
  // window either side of its release day.
  lift: Object.freeze({
    release: Object.freeze({
      opts: Object.freeze([]),
      dynamic: 'releases',
      // S9 · U5 (live-QA 1) — see `geo.song`'s `gapNoun`. THE DEFECT THIS
      // FIXES: the sentence printed "Did ◇ nothing selectable lift my
      // streams" while six releases were selectable and simply none was
      // CHOSEN yet. "Nothing selectable" is a claim about the build; "no
      // release" is a statement about the slot, and question-bar.js now tells
      // the two apart by counting the enabled options rather than assuming.
      gapNoun: 'no release',
      label: (v, _songs, releases) => {
        const hit = (releases || []).filter((r) => r.id === v)[0];
        return hit ? hit.title : v;
      },
      // A release is SELECTABLE when it has a release date on record — that is
      // the anchor a before-and-after window is measured from, and the only
      // thing a chip can honestly know without computing. Whether the window
      // turns out to be computable (enough captured days before the release to
      // establish a pace) is answered in the answer register with the read
      // model's own typed reason — see families/lift.js's header.
      dis: (v, _songs, releases) => {
        const hit = (releases || []).filter((r) => r.id === v)[0];
        return !(hit && hit.ok === true);
      },
      note: (v, _songs, releases) => {
        const hit = (releases || []).filter((r) => r.id === v)[0];
        if (hit && hit.ok === true) return hit.date ? 'released ' + hit.date : 'released';
        return 'no release date on record';
      },
    }),
    win: Object.freeze({
      opts: Object.freeze(['14', '28']),
      label: (v) => v + ' days',
    }),
  }),
  // S9 · U4 — surges (families/surges.js). `scope` is a PURE client-side
  // filter over the one fetched item list — the read has no window param, so
  // no chip here pretends to change what is fetched.
  surges: Object.freeze({
    scope: Object.freeze({
      opts: Object.freeze(['all', 'posts', 'releases']),
      label: (v) => (v === 'posts' ? 'social posts' : v === 'releases' ? 'releases' : 'anything'),
    }),
  }),
  // S9 · U4 — post trajectories (families/trajectories.js).
  trajectories: Object.freeze({
    days: Object.freeze({
      opts: Object.freeze(['7', '14', '30']),
      label: (v) => v + ' days',
    }),
  }),
  // S9 · U4 — pitching ROI (families/pitching.js). `view` picks which of the
  // three lifecycle questions (§2.7) this one family answers.
  pitching: Object.freeze({
    view: Object.freeze({
      // 1.6 B6: the latency view is deleted (date_resolved is mostly the import date).
      opts: Object.freeze(['roi', 'concentration']),
      label: (v) => (v === 'concentration' ? 'where do accepted placements concentrate'
        : 'did it pay off, overall'),
    }),
  }),
  // U15 (2026-09-24 optimize-16) — launch curves: how far after release day.
  launch: Object.freeze({
    weeks: Object.freeze({ opts: Object.freeze(['8', '12']), label: (v) => v + ' weeks' }),
  }),
});

/**
 * The families (EXPLORE-REFINED.html:522-537 `INV`, verbatim `k`/`tpl`/`s` for
 * the original five; S9 §2.7 grows the roster from there — `lift` is U3's).
 *
 * `tpl` is the sentence template: plain strings interleaved with `{p:'<param>'}`
 * slots. Rendering it is question-bar.js's job; this is the data.
 */
export const INV = Object.freeze([
  Object.freeze({
    id: 'growth',
    k: 'release growth · streaming',
    group: 'streaming',
    tpl: Object.freeze(['Over the last ', Object.freeze({ p: 'win' }), ', which releases grew the most by ', Object.freeze({ p: 'rank' }), '?']),
    // numbers-17 U5 (owner ruling 2026-10-12): one combined gain per release, breakdown beside it.
    s: 'Ranks every release by its combined streams gained across services in the chosen window, each service over its own dates, with the per-service breakdown shown.',
    empty: 'No release gained streams in this window.',
  }),
  Object.freeze({
    id: 'outliers',
    k: 'post outliers · social',
    group: 'social',
    tpl: Object.freeze(['Which posts ran ', Object.freeze({ p: 'thr' }), ' or more ', Object.freeze({ p: 'dir' }), ' their account baseline?']),
    s: 'Measures each account against its own median — never comparing platforms to each other.',
  }),
  Object.freeze({
    id: 'crossplat',
    k: 'cross-platform · social',
    group: 'social',
    tpl: Object.freeze(['Same video, every platform — who wins on ', Object.freeze({ p: 'metric' }), '?']),
    s: 'Compares videos you posted to more than one platform, on the metric you pick.',
    // 2026-09-24 optimize-16 (U17) — MERGED into Compare (the audit's verdict:
    // it is the same `compare.load split:'same-post'` payload). It is no longer
    // offered in Ask's Browse list or the question menu; its matchups now seed
    // Compare's "Start from a suggestion" state (compare/view.js). The family
    // stays registered so the legacy 'compare' deep link and saved questions
    // naming it still open an answer rather than a dead end.
    retired: 'compare',
  }),
  Object.freeze({
    id: 'timing',
    k: 'potential drivers · social ↔ streaming',
    group: 'cross',
    tpl: Object.freeze([
      'What might explain a rise in ', Object.freeze({ p: 'metric' }), '? Show me ',
      Object.freeze({ p: 'sens' }), '.',
    ]),
    s: 'Starts from the rises, then ranks every post and release that preceded one — nothing '
      + 'is pre-picked for being big. Co-occurrence, never cause.',
  }),
  Object.freeze({
    id: 'geo',
    k: 'geography · streaming',
    group: 'streaming',
    tpl: Object.freeze(['Where did ', Object.freeze({ p: 'song' }), '’s listeners come from?']),
    // 2026-09-24 optimize-16 (U17) — the audit's truth fix: the only writer of
    // per-song geography in this build is the captured dashboard import (Apple
    // Music today), not Spotify. The body (families/geo.js, U1) names the real
    // source per song; this line no longer claims one.
    s: 'Per-song listener geography from the artist-dashboard windows you captured.',
    pending: true,
  }),
  // S9 · U3 — RELEASE LIFT (§2.7, "IN"). Titled for the METHOD it runs, not for
  // a different statistic that shares the word: this is an event study around
  // release day, and its calculation prose names it as one. It is never
  // substituted for the release-detail 30-day lift, which is a different
  // number answering a different question.
  Object.freeze({
    id: 'lift',
    k: 'release lift · streaming',
    group: 'streaming',
    tpl: Object.freeze(['Did ', Object.freeze({ p: 'release' }), ' lift my streams within ', Object.freeze({ p: 'win' }), ' of release?']),
    s: 'Compares the captured streams after a release against the pace before it. A timing pattern, never proof.',
  }),
  // S9 · U4 — SURGES (§2.7, "IN"). Reads the same already-gated engine
  // Today's "Surging Now" door reads; the `scope` chip filters the fetched
  // list client-side (the read itself has no window parameter).
  Object.freeze({
    id: 'surges',
    k: 'surging now · streaming',
    group: 'streaming',
    tpl: Object.freeze(['What surged, among ', Object.freeze({ p: 'scope' }), '?']),
    s: 'Reads the same honesty-gated mover list Today’s "Surging Now" door reads — never a looser second definition.',
    // 2026-09-24 optimize-16 (U17) — MERGED into Ask's suggested questions
    // (ask.js ranks the same sustained-rise findings Today's door reads, as
    // "Why did X rise?" cards). No longer a separate Browse entry; kept
    // registered so saved questions naming it still open.
    retired: 'suggestions',
  }),
  // S9 · U4 — POST TRAJECTORIES (§2.7, "IN"). t=0-aligned per-post lines, no
  // fabricated averaged curve (see families/trajectories.js's header).
  Object.freeze({
    id: 'trajectories',
    k: 'post trajectories · social',
    group: 'social',
    // S9 · U5 (live-QA 3): the trailing ' days?' is now just '?'. `CHIPS
    // .trajectories.days.label` already renders the unit ("7 days"), so the
    // template's own " days" printed it twice — "in their first 7 days days?".
    // Fixed HERE rather than by stripping the unit from the chip label: the
    // label is what the option ROW in the popover reads, and a bare "7" there
    // would be the unit-less figure the type ladder forbids.
    tpl: Object.freeze(['How do my posts behave in their first ', Object.freeze({ p: 'days' }), '?']),
    s: 'Aligns each post at its own publish day; a real median of the captures that exist, never a smoothed curve.',
  }),
  // S9 · U4 — PITCHING ROI (§2.7, "IN, widened by the audit"). One family,
  // two lenses behind the `view` chip (1.6 B6 cut the latency lens).
  Object.freeze({
    id: 'pitching',
    k: 'pitching · pitching',
    group: 'pitching',
    tpl: Object.freeze([Object.freeze({ p: 'view' })]),
    s: 'Funnel, cost honesty (NULL credits never read as 0), and where accepted placements concentrate.',
  }),
  // U15 (2026-09-24 optimize-16) — LAUNCH CURVES. Every release's cumulative
  // streams aligned at its own release day; the latest against the median.
  Object.freeze({
    id: 'launch',
    k: 'launch curves · streaming',
    group: 'streaming',
    tpl: Object.freeze(['How did each release start, over its first ', Object.freeze({ p: 'weeks' }), '?']),
    s: 'Lines up every release at its own release day and sets the latest against the catalog median.',
  }),
]);

export const FAMILY_IDS = Object.freeze(INV.map((i) => i.id));

/**
 * 2026-09-24 optimize-16 (U17) — the families Ask still OFFERS (Browse, the
 * question menu, the askable count). A `retired` family is merged elsewhere
 * (crossplat → Compare, surges → Ask's suggestions) but stays registered so a
 * saved question or an old deep link naming it still resolves.
 */
export function offeredFamilies(registry = INV) {
  return registry.filter((i) => !i.retired);
}

/**
 * 2026-09-24 optimize-16 (U17) — families CUT outright, and where a saved
 * question naming one now lands. `milestones` read hand-typed markers; Today's
 * milestone-ladder detector computes real crossings, so the saved question
 * reopens on release growth with the reason stated (answer.js / handlers.js).
 */
export const RETIRED_FAMILY_REDIRECTS = Object.freeze({
  milestones: Object.freeze({
    to: 'growth',
    why: 'The milestones question was retired. Today\u2019s milestone card shows real crossings '
      + 'measured from your captures, so this opens release growth instead.',
  }),
});

/**
 * The family menu's domain grouping (S9-EXPLORE-REDESIGN.md §2.7, "the family
 * menu at 10"): mono group headers, reusing each family's own `k` suffix as
 * the grouping vocabulary rather than a second name for the same domain.
 * `growth`/`geo` (and `lift`/`surges`/`milestones` once U3/U4 land) group
 * under `streaming`; `outliers`/`crossplat` (and `trajectories`) under
 * `social`; `timing` alone under `cross` ("Social ↔ Streaming" — it is the
 * one family that reads both); `pitching` (U4) gets its own group. The menu
 * derives its sections from `INV[].group` + this order — a family added to
 * `INV` with a `group` already in this list needs ZERO menu-code changes.
 */
export const GROUP_ORDER = Object.freeze(['streaming', 'social', 'cross', 'pitching']);
export const GROUP_LABELS = Object.freeze({
  streaming: 'Streaming',
  social: 'Social',
  cross: 'Social ↔ Streaming',
  pitching: 'Pitching',
});

/** The default family, and the one `cur` starts on (EXPLORE-REFINED.html:538). */
export const DEFAULT_FAMILY = 'growth';

/** Look up a family by id; `null` for an unknown id (never a silent fallback). */
export function familyById(id) {
  const hit = INV.filter((i) => i.id === id)[0];
  return hit || null;
}

/** Is `id` one of the five? */
export function isFamily(id) {
  return FAMILY_IDS.indexOf(id) >= 0;
}

/**
 * The per-family PLATFORM SCOPE the scope row states
 * (EXPLORE-REFINED.html:600-605 `renderScopes`'s `src` map, verbatim).
 *
 * This is a DECLARATION of which platforms a family's analysis reads, not a
 * claim that the workspace has any of them. The scope row intersects it with
 * `window.api.accounts.list` before printing a logo — a logo for a platform
 * this artist has never connected would be a claim about a connection that
 * does not exist.
 */
export const FAMILY_PLATFORMS = Object.freeze({
  growth: Object.freeze(['spotify', 'applemusic', 'youtubemusic', 'pandora', 'amazon', 'youtube', 'soundcloud']),
  outliers: Object.freeze(['tiktok', 'instagram', 'youtube', 'facebook', 'twitch']),
  crossplat: Object.freeze(['tiktok', 'instagram', 'youtube', 'facebook']),
  // Candidates are enumerated across every social platform the persona owns;
  // the rise itself is read from the streaming side.
  timing: Object.freeze(['tiktok', 'instagram', 'youtube', 'facebook', 'spotify']),
  // 2026-09-24 optimize-16 (U1 item 50): per-song geography is read from
  // whichever platform captured the window — every release_geo row in the store
  // is Apple Music — so the scope row declares both, Apple first. The family
  // body picks the window from the data, never from this list.
  geo: Object.freeze(['applemusic', 'spotify']),
  lift: Object.freeze(['spotify', 'applemusic', 'youtubemusic', 'pandora', 'amazon', 'soundcloud']),
  // S9 · U4 — surges reads BOTH posts (social) and releases (streaming);
  // trajectories is social-only; milestones/pitching have no platform concept
  // at all (artist-level, dated markers / curator relationships), so their
  // scope row states no platform logos.
  surges: Object.freeze(['tiktok', 'instagram', 'youtube', 'facebook', 'twitch', 'spotify', 'applemusic', 'youtubemusic', 'pandora', 'amazon', 'soundcloud']),
  trajectories: Object.freeze(['tiktok', 'instagram', 'youtube', 'facebook', 'twitch']),
  pitching: Object.freeze([]),
  // U15 — launch curves read the same streaming catalog as growth/lift.
  launch: Object.freeze(['spotify', 'applemusic', 'youtubemusic', 'pandora', 'amazon', 'youtube', 'soundcloud']),
});

/**
 * The per-family PERIOD word for the scope row
 * (EXPLORE-REFINED.html:606-608 `renderScopes`'s `per` map).
 *
 * `growth` reads its live window chip, exactly as the artifact does. The four
 * remaining entries are the artifact's own baked date ranges — a baked date
 * range is a claim about which captures exist, so the port returns `null` for
 * them and the scope row renders the typed-absent window instead of the
 * artifact's demo strings. Recorded as D-U50-2.
 */
export function periodLabel(familyId, params) {
  if (familyId === 'growth') {
    const win = params && params.growth ? params.growth.win : DEFAULT_PARAMS.growth.win;
    const lab = WIN_LABELS[win];
    // 2026-09-24 optimize-16 (U17) — each release's window ends at ITS newest
    // capture, not today; "Last 90 days" was untrue after a collection lapse.
    return lab ? lab + ' to each release’s latest capture' : null;
  }
  if (familyId === 'outliers') return 'All captured posts';
  if (familyId === 'crossplat') return 'Recent groups';
  if (familyId === 'lift') {
    const win = params && params.lift ? params.lift.win : DEFAULT_PARAMS.lift.win;
    // The window is a chip, so this label is live. It states the SPAN either
    // side of a release day, never a date range — the anchor is per release.
    return win ? `${win} days either side of release` : null;
  }
  if (familyId === 'trajectories') {
    const days = params && params.trajectories ? params.trajectories.days : DEFAULT_PARAMS.trajectories.days;
    return days ? `First ${days} days after publish` : null;
  }
  if (familyId === 'launch') { // U15
    const weeks = params && params.launch ? params.launch.weeks : DEFAULT_PARAMS.launch.weeks;
    return weeks ? `First ${weeks} weeks after each release` : null;
  }
  // timing / geo / surges / pitching: no live window to state. See D-U50-2.
  return null;
}

/**
 * The option list for one param, resolved. `songs` is the dynamic source for
 * `geo.song` — `[{ id, title, ok }]`, where `ok` is "a capture exists for this
 * song". Returns `[{ v, label, disabled, reason }]`, the shape
 * components/chips.js takes.
 */
export function paramOptions(familyId, param, { songs = [], releases = [] } = {}) {
  const fam = CHIPS[familyId];
  if (!fam) return [];
  const c = fam[param];
  if (!c) return [];
  // `dynamic` names WHICH workspace-owned list feeds this chip. Adding a third
  // dynamic source means adding one entry here and one named argument — the
  // per-option callbacks all receive both lists, so a chip only reads its own.
  const sources = { songs: songs || [], releases: releases || [] };
  const values = c.dynamic ? (sources[c.dynamic] || []).map((s) => s.id) : c.opts;
  return values.map((v) => {
    const disabled = typeof c.dis === 'function' ? !!c.dis(v, songs, releases) : false;
    const note = typeof c.note === 'function' ? c.note(v, songs, releases) : '';
    return {
      v,
      label: String((c.label || ((x) => x))(v, songs, releases)),
      disabled,
      // A disabled option ALWAYS carries its reason — chips.js refuses to
      // emit one without it, which is what makes "greyed and silent"
      // structurally impossible rather than a convention.
      reason: disabled ? { text: note || 'not available in this build' } : undefined,
      note,
    };
  });
}

/** The display word for the currently-selected value of one param. */
export function paramLabel(familyId, param, value, { songs = [], releases = [] } = {}) {
  const fam = CHIPS[familyId];
  if (!fam || !fam[param]) return null;
  if (value == null || value === '') return null;
  const c = fam[param];
  const lab = (c.label || ((x) => x))(value, songs, releases);
  return lab == null ? null : String(lab);
}

/**
 * variantCount(inv, opts) → the number of distinct questions this family can
 * ask, EXPLORE-REFINED.html:539-541 verbatim in behaviour: the product of each
 * param's NON-DISABLED option count.
 *
 * A family whose every option is disabled counts **0**, and that is the honest
 * answer — it cannot ask a question at all. (The artifact's `geo` had one
 * enabled sample and therefore counted 1; the port has no collector, so it
 * counts 0 until one ships. That is the number moving because the build
 * changed, which is exactly what this count is for.)
 */
export function variantCount(inv, opts = {}) {
  const fam = inv && CHIPS[inv.id];
  if (!fam) return 0;
  const params = Object.keys(fam);
  if (!params.length) return 0;
  return params.reduce((n, p) => n * paramOptions(inv.id, p, opts).filter((o) => !o.disabled).length, 1);
}

/**
 * askableQuestions(opts) → the footer's number
 * (EXPLORE-REFINED.html:546 `const total = INV.reduce(...)`).
 *
 * COMPUTED FROM THE LIVE REGISTRY, never typed. Disabling one option changes
 * it; that is the unit's own acceptance check (b).
 */
export function askableQuestions(opts = {}) {
  // U17: retired (merged) families are not offered, so they are not counted.
  return offeredFamilies().reduce((n, i) => n + variantCount(i, opts), 0);
}

/**
 * The four "ask why →" deep links (EXPLORE-REFINED.html:1490-1495 `ASKWHY`,
 * verbatim). The chips themselves are emitted by the Audience panels (U-53);
 * the target family + param patch live here so the two cannot drift, and the
 * `a-askwhy` handler (handlers.js) applies the patch.
 *
 * `countries`/`cities` patch nothing: the artifact patched `{song:'daydreamer'}`,
 * a baked sample id this build has no capture for (§4 D-07). The link still
 * lands on the geo family, which then states its own awaiting-collector case.
 */
export const ASKWHY = Object.freeze({
  // The timing family was rebuilt (2026-08-27): the patch now names the chips
  // that exist. A stale {lag, src} patch would have set two params the family no
  // longer reads, silently landing the reader on the default question — a dead
  // deep link that still looked live.
  followers: Object.freeze({ inv: 'timing', patch: Object.freeze({ metric: 'listeners', sens: 'balanced' }), lab: 'ask why → potential drivers' }),
  gender: Object.freeze({ inv: 'outliers', patch: Object.freeze({ thr: '3', dir: 'above' }), lab: 'ask why → post outliers' }),
  countries: Object.freeze({ inv: 'geo', patch: Object.freeze({}), lab: 'ask why → song geography' }),
  cities: Object.freeze({ inv: 'geo', patch: Object.freeze({}), lab: 'ask why → song geography' }),
});

/**
 * The four segments (S9-EXPLORE-REDESIGN.md §2.1, masthead order): ask ·
 * compare · reference · hand-off — Investigations · Compare · Audience ·
 * Report.
 *
 * S9 · U5 landed COMPARE (§2.6). REPORT is still an OWNER-DIRECTED CAPABILITY
 * that does not exist yet (U10 builds it); until then it renders as an honest,
 * PRESENT-and-disabled seat, never hidden, carrying its own typed `reason` —
 * the seat vocabulary the segment row's `renderSegments` uses to keep a dead
 * click structurally impossible (no `data-action` on a disabled seat) rather
 * than merely styled inert.
 *
 * **DEFAULT: Investigations** (§2.1) — this SUPERSEDES the incumbent
 * Audience default, citing it per DESIGN-LAWS-REGISTRY.md:291-355. Audience
 * stays fully live and one click away; it is no longer the first paint.
 *
 * `icon` — owner ruling 10.6a (2026-08-27, docs/handoffs/
 * HANDOFF-INTERNAL-ALPHA-20260827.md §10.6a): the row left its own row and
 * became a slim vertical glass icon rail on Explore's left edge (the T5
 * Settings-rail idiom, screens/settings/rail.js). Icons are REGISTRY-DERIVED,
 * never hand-drawn in the rail markup — `icon` names an entry in icons.js's
 * `PATHS`, and question-bar.js's `renderSegments` is the one place that turns
 * it into an `<svg>`. The four names are the ruling's own picks: the spark
 * glyph the question bar's own field already carries (`sparkles` — the
 * closest registry entry to `question-bar.js`'s inline SPARK_SVG, itself not
 * a registry member and therefore not reusable here), side-by-side bars for
 * Compare (`bar-chart`), the people glyph this app already uses for a roster
 * of accounts (`users` — layout/shell.js's own Roster nav item takes the same
 * glyph for the same "a group of people" idea PLATFORM_META-adjacent surfaces
 * reach for), and the document glyph already named for this exact surface
 * (`report`).
 */
export const SEGMENTS = Object.freeze([
  // 2026-09-24 optimize-16 (U17) — the seat is named for what it does now:
  // ASK. The id stays 'investigations' so saved questions, deep links and the
  // router's rehome targets keep resolving (a stable handle, like timing's id).
  Object.freeze({ id: 'investigations', label: 'Ask', icon: 'sparkles' }),
  // S9 · U5 — BUILT. The seat's `disabled: true` + typed reason are gone
  // because the thing they described is no longer true: screens/explore/
  // compare/** renders this segment (§2.6, the owner-directed fresh design).
  // A "not built yet" reason on a built surface is the same class of untruth
  // as a fabricated figure, so it is removed rather than reworded.
  Object.freeze({ id: 'compare', label: 'Compare', icon: 'bar-chart' }),
  Object.freeze({ id: 'audience', label: 'Audience', icon: 'users' }),
  // S9 · U10 — BUILT, and with it the LAST disabled seat in this row is gone:
  // all four segments now render. The `disabled: true` + typed reason are
  // removed for the same reason Compare's were at U5 — a "not built yet" reason
  // on a built surface is the same class of untruth as a fabricated figure, so
  // it goes rather than being reworded. screens/explore/report/** renders this
  // segment (§2.5/§2.5b, the app-wide export composer).
  Object.freeze({ id: 'report', label: 'Report', icon: 'report' }),
]);

export const DEFAULT_SEGMENT = 'investigations';

/** Does `id` name one of the four segments (built or not)? */
export function isSegment(id) {
  return SEGMENTS.some((s) => s.id === id);
}

/** Does `id` name a segment that actually renders today — i.e. not the
 * present-but-disabled Report seat? A route can never land on a disabled
 * segment: every caller that resolves `ctx.exploreSeg` for rendering or
 * navigation must pass it through this, not `isSegment` alone. */
export function isSegmentEnabled(id) {
  return SEGMENTS.some((s) => s.id === id && !s.disabled);
}

/**
 * geoQuestionUnit(songs, songId) → the word the song's geography window counts
 * in: "plays" (Apple), "streams" (Spotify), else "listeners". Never a fixed
 * "streams" claim over an Apple Music capture.
 */
export function geoQuestionUnit(songs, songId) {
  const hit = (Array.isArray(songs) ? songs : []).find((s) => s && songId != null && String(s.id) === String(songId));
  return (hit && hit.unit) || 'listeners';
}
