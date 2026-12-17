// screens/today/widgets/pinned-post.js — U-25 · Social / pins batch.
//
// PORTED FROM TODAY-REFINED.html:4142-4257 (`WIDGETS['pinned-post']`), with the
// renderers at :5344-5434 (`pinLatest`, `pinProgress`, `pinProgressText`,
// `pinProgressTone`, `pinnedPostHTML`), the B12 budget block at :5393-5398 and
// the arrangement CSS at :745-760 / :1177-1195.
//
// ── WHAT THIS WIDGET IS, IN ONE SENTENCE ───────────────────────────────────
//
// A pin measures ONE captured post against ITS OWN earlier capture, in the
// post's OWN headline metric, and prints the two dates it measured between.
// Views, likes and comments are different measurements and are never differenced
// across each other. THE WINDOWS DIFFER PER POST — these posts were captured on
// their own schedules — so each row states its own two dates on its face rather
// than sharing one window.
//
// SEVEN TYPED OUTCOMES, NEVER COLLAPSED (`pinProgress`): `delta` is the only one
// that prints a number. `atlatest`, `nohist`, `nopin`, `prepin`, `nometric` and
// `notfetched` are sentences, because a post with no second capture has not
// "changed by 0" — it has not been measured twice, and a zero there would be an
// invented reading. (`nopin` is the port's own sixth; see D-U25-6 at
// `pinDateLabel`. `notfetched` is FIX-U25-F's seventh; see below.)
//
// ── WHERE THE POSTS COME FROM, AND THE ONE GAP THAT REMAINS ────────────────
//
// The post SET is live: this file imports `latest-posts.js`'s data lane rather
// than declaring a second copy of it, so both templates read one capture set
// from one `loadPostHistoryVM` call (D-U22-1's convention).
//
// THE PER-POST CAPTURE SERIES IS NOT READ HERE — FIX-U25-F, and the correction
// matters more than the gap. `v2.postHistory.load` is a post INDEX: one row per
// post carrying its latest figures. The first port concluded from that that "no
// per-post capture-series read model exists anywhere in the product", WHICH IS
// FALSE — `post_metric_points` is read by `post-detail-read-model.js` and served
// on `v2:postDetail:load`. Building on the false ground made every pin resolve to
// `nohist` and print "no capture history for this post": a finding about the
// dataset produced by never reading it.
//
// What is TRUE is a fact about this board: the series is a PER-POST read, no
// bulk channel exists, and the thin adapter that would expose it as a raw
// per-capture series is not in the tree (`adapters/**` is outside this unit's
// lane). So every pin resolves to `notfetched` and says the board does not read
// it. The card still draws no flat line, invents no second point and prints no
// zero change — and it no longer asserts anything about the posts. The contract
// the missing adapter must satisfy is documented at `postCaptureSeries()` in
// `latest-posts.js`; SCOPE-DEBT SD-U25-1.
//
// D-03 governs the pictures exactly as it does on the posts strip: the post's own
// captured cover where the read model has one, a clearly tagged stand-in where a
// release cover is borrowed, and the platform-tinted fallback otherwise. Never an
// unlabelled image.
//
// `pinnedAt` is stamped from the DATASET CLOCK, never from a wall clock — the
// same rule the countdown obeys. In the shipping app a pin stamps THE DAY YOU
// PIN IT and cannot be moved.
//
// RECORDED DEVIATION (L1) — D-U25-2. The artifact's `pinnedAt` knob offers a
// back-dating chip row it documents as "a demo affordance that lets this mockup
// back-date the pin". The port keeps the KNOB (its option list is the union of
// the selected posts' own capture dates, which is a real fact about the data)
// and keeps the disabled-with-reason branch, but it does not carry the mockup's
// framing sentence onto a shipping face. Logged rather than silently dropped.
//
// No DOM, no `await`, no `window.api`, no wall clock, no inline `on*`.

import { registerWidget, budget } from '../board.js';
import { activeWorkspaceName } from '../workspace.js';
import { absentHere, absentNote, noData } from '../../../components/absence.js';
import { moreLink } from '../../../components/chips.js';
import { escapeHtml, bidi, getPlatformMeta } from '../../../lib.js';
import { exact, signed, dspRaw, pr } from '../../../adapters/_shared/format.js';
import { datasetDate, dnum } from '../../../adapters/_shared/dataset-clock.js';
import { platformBrandGlyph } from '../../../components/platform.js';
import {
  capturedPosts, postCaptureSeries, postThumbHTML, ensurePostsLoaded,
  postsLanePhase, postsLaneAbsent, postsLaneNote, pubLabel, pubFaceHTML,
  warmPostCovers, NO_FIGURE_FACE, NO_FIGURE_ARIA,
} from './latest-posts.js';

/* FIX-U25-A · the one sentence this template hands the shared lane gates, so
   every state names BOTH the gate and what this card was trying to read. */
const LANE_LEAD = 'A pin measures one captured post against its own earlier capture.';

function ws() { return activeWorkspaceName() || 'this workspace'; }

/** One post record by its stable index, or null when there is no reading.
 *  Starting the lane here matters: this template can be the only one of the two
 *  on the board, and a card that never asks for its data never gets any. */
function postAt(i) {
  ensurePostsLoaded();
  const all = capturedPosts();
  if (!all) return null;
  return all.filter((p) => String(p.i) === String(i))[0] || null;
}

/**
 * That post's own capture series, oldest first.
 *
 * FIX-U25-F · `null` and `[]` ARE DIFFERENT ANSWERS and this function no longer
 * collapses them. `null` = the series was NOT READ by this board (unknown);
 * `[]` = it was read and the post has no captures. The first port coerced the
 * first into the second with `|| []`, which is how every pin came out as
 * `nohist` — a finding about the post — when the true state was that nothing had
 * been read. `seriesKnown()` is the discriminator; `histOf()` is the safe array
 * for the call sites that only need to iterate.
 */
function seriesOf(i) { return postCaptureSeries(i); }
function seriesKnown(i) { return Array.isArray(seriesOf(i)); }
function histOf(i) { const h = seriesOf(i); return Array.isArray(h) ? h : []; }

/** The selected indices that actually resolve to a captured post. */
function selected(cfg) {
  return ((cfg && cfg.posts) || []).filter((i) => !!postAt(i));
}

/** The newest capture at or before `iso`, or null when the pin predates them all. */
function histAtOrBefore(h, iso) {
  let found = null;
  for (let i = 0; i < h.length; i += 1) {
    if (dnum(h[i][0]) <= dnum(iso)) found = h[i]; else break;
  }
  return found;
}

/** The union of capture dates across a set of post indices, ascending. */
function histDatesFor(idxs) {
  const seen = {};
  (idxs || []).forEach((i) => histOf(i).forEach((pt) => { seen[pt[0]] = 1; }));
  return Object.keys(seen).sort();
}

/**
 * pinLatest(i) — the figure the tile prints.
 * `hasHist` distinguishes "one capture, full stop" from "a real series whose
 * latest capture happens not to carry the headline metric" — the two must never
 * share a label.
 */
function pinLatest(i) {
  const p = postAt(i);
  const h = histOf(i);
  if (!p) return null;
  /* FIX-U25-F · `hasHist:null` — the series was not read, so whether this post
     has one is unknown. `false` would say it has none. */
  if (!seriesKnown(i)) return { v: p.value, metric: p.metric, at: null, hasHist: null };
  if (!h.length) return { v: p.value, metric: p.metric, at: null, hasHist: false };
  const last = h[h.length - 1];
  const v = last[1][p.metric];
  return v == null
    ? { v: p.value, metric: p.metric, at: null, hasHist: true }
    : { v, metric: p.metric, at: last[0], hasHist: true };
}

/**
 * pinDateLabel(cfg) — the pin date as a SENTENCE-SAFE string.
 *
 * RECORDED DEVIATION (L1) — D-U25-6. The artifact's `DATASET_DATE` is a literal
 * that always exists, so `cfg.pinnedAt || DATASET_DATE` can never be empty there.
 * In the port the dataset clock is `null` until a real capture date seeds it, and
 * `'pinned ' + null` prints the word "null" on a face. A pin with no date is a
 * real state here and it says so. Six typed outcomes rather than five, for the
 * same reason the other five exist: the states must never be collapsed.
 */
function pinDateLabel(cfg) {
  const at = pinDate(cfg);
  return at || 'no pin date recorded';
}

/** The raw pin date, or null when neither the cfg nor the clock has one. */
function pinDate(cfg) {
  return ((cfg && cfg.pinnedAt) || datasetDate()) || null;
}

/**
 * SEVEN typed outcomes, never collapsed. Only `delta` prints a number.
 *
 * FIX-U25-F adds `notfetched` as the SEVENTH, and it is the one this build
 * actually reaches. `nohist` is a finding about the post — it has been looked at
 * and holds one capture. `notfetched` is a fact about this board — it did not
 * look. Collapsing them, as the first port did, printed a claim about every
 * pinned post that no read supported. The other six stay exactly as they were
 * and become reachable the moment the series adapter named in
 * `latest-posts.js:postCaptureSeries()` exists; nothing below them was rewritten
 * for the gate.
 */
function pinProgress(i, pinnedAt) {
  const p = postAt(i);
  const h = histOf(i);
  if (!p) return { kind: 'nohist' };
  if (!seriesKnown(i)) return { kind: 'notfetched' };
  if (!h.length) return { kind: 'nohist' };
  /* D-U25-6: a pin with no date has no window, which is a different statement
     from a pin whose window found no earlier capture. */
  if (!pinnedAt) return { kind: 'nopin' };
  const last = h[h.length - 1];
  const base = histAtOrBefore(h, pinnedAt);
  if (!base) return { kind: 'prepin', first: h[0][0] };
  if (base[0] === last[0]) return { kind: 'atlatest', at: last[0] };
  const m = p.metric;
  if (base[1][m] == null || last[1][m] == null) {
    return { kind: 'nometric', metric: m, from: base[0], to: last[0] };
  }
  return { kind: 'delta', metric: m, change: last[1][m] - base[1][m], from: base[0], to: last[0] };
}

/* Metric names are stored plural because that is how the capture carries them; a
   change of exactly one is printed singular so the sentence reads. */
function metricWord(metric, n) {
  return Math.abs(n) === 1 ? String(metric).replace(/s$/, '') : metric;
}

function pinProgressText(prg, pinnedAt) {
  if (prg.kind === 'delta') {
    return signed(prg.change) + ' ' + metricWord(prg.metric, prg.change)
      + ' since the ' + prg.from + ' capture';
  }
  if (prg.kind === 'atlatest') {
    return 'pinned at the latest capture (' + prg.at + ') — change shows at the next capture';
  }
  if (prg.kind === 'nohist') return 'no capture history for this post';
  /* FIX-U25-F — the gate, not a finding. A per-post capture series exists in
     this product; this board does not read it, so no change is measured here and
     none is claimed absent. */
  if (prg.kind === 'notfetched') {
    return 'this board does not read this post’s capture series, so no change is measured';
  }
  /* D-U25-6 — no pin date, therefore no window. Not the same as a window that
     found nothing, and not the same as no history. */
  if (prg.kind === 'nopin') {
    return 'no pin date is recorded, so there is no window to measure across';
  }
  if (prg.kind === 'prepin') {
    return 'no capture at or before ' + pinnedAt + ' — its first is ' + prg.first;
  }
  return 'its captures do not carry ' + prg.metric + ' at both ends of this window';
}

function pinProgressTone(prg) {
  if (prg.kind !== 'delta') return 'none';
  return prg.change > 0 ? 'up' : prg.change < 0 ? 'dn' : 'flat';
}

const TO_CONTENT = { action: 'route', data: { route: 'content' } };

/**
 * statementOf(cfg) — the per-pin progress sentence.
 *
 * A MODULE FUNCTION, not a method: the artifact reads it back off the registry
 * (`WIDGETS['pinned-post'].statement(cfg)`) from inside `note()`, and `defStr`
 * in the ported board calls a template's field as a bare function — `this` is
 * undefined under ESM strict mode, so a method that called `this.statement()`
 * would throw the moment the ⓘ opened. One function, two call sites.
 */
function statementOf(cfg) {
  const idxs = selected(cfg);
  if (!idxs.length) return 'No post is pinned.';
  if (idxs.length > 1) {
    return idxs.length + ' pinned posts, each measured from its own pinned capture';
  }
  const i = idxs[0];
  const p = postAt(i);
  const prg = pinProgress(i, pinDate(cfg));
  if (prg.kind === 'delta') {
    return p.handle + (prg.change >= 0 ? ' gained ' : ' lost ') + exact(Math.abs(prg.change))
      + ' ' + metricWord(prg.metric, prg.change) + ' since the ' + prg.from + ' capture';
  }
  if (prg.kind === 'atlatest') return p.handle + ' is pinned at its latest capture, ' + prg.at;
  if (prg.kind === 'nohist') return p.handle + ' has no capture history in this extract';
  if (prg.kind === 'notfetched') {
    return p.handle + '’s capture series is not read by this board, so no change is measured for it';
  }
  if (prg.kind === 'prepin') {
    return p.handle + ' had no capture yet on ' + pinDateLabel(cfg) + '.';
  }
  return p.handle + ' carries no ' + prg.metric + ' at both ends of this window.';
}

registerWidget('pinned-post', {
  // 2026-09-27 optimize-16 widgets: merged into `posts`. Hidden from the
  // add gallery/dock; the code stays and migration.js pass 3 maps existing
  // placements onto `posts`.
  hidden: true,
  multi: true,
  /* B13. Board title is the plain noun; the per-post progress statement is
     printed on every row of the face and preserved at the top of the ⓘ. */
  title: 'Pinned posts',
  tray: 'Pinned posts',

  statement: statementOf,

  kicker(cfg) {
    /* FIX-U25-A: the lane's state, not a claim about the dataset, until the
       lane has answered. */
    if (postsLanePhase() !== 'ready') {
      const ph = postsLanePhase();
      return ph === 'failed' ? 'the post capture set did not answer'
        : ph === 'no-bridge' ? 'no application bridge here'
          : ph === 'no-workspace' ? 'no workspace selected'
            : 'reading the capture set';
    }
    const all = capturedPosts();
    if (!all || !all.length) return 'no captured posts in this workspace';
    const n = ((cfg && cfg.posts) || []).length;
    return (pinDate(cfg) ? 'pinned ' + pinDateLabel(cfg) : pinDateLabel(cfg)) + ' · ' + n + ' of ' + all.length
      + ' captured posts · each vs its own captures';
  },

  /* The newest capture date any pinned post rests on — a CAPTURE date. With no
     reading, the dataset clock states what it is instead of claiming one. */
  stamp(cfg) {
    const ds = selected(cfg).map((i) => histOf(i)).filter((h) => h.length)
      .map((h) => h[h.length - 1][0]).sort();
    return ds.length ? ds[ds.length - 1] : datasetDate();
  },

  note(cfg) {
    /* FIX-U25-A · the four lane gates first; only past them is there a dataset
       to describe. */
    const gate = postsLaneNote(LANE_LEAD);
    if (gate) return gate;
    const all = capturedPosts();
    if (!all) {
      return absentNote('captured posts',
        'A pin measures one captured post against its own earlier capture. No post capture for '
        + ws() + ' is in this dataset.', { stampIso: datasetDate() });
    }
    const pinnedAt = pinDate(cfg);
    const idxs = selected(cfg);
    if (!idxs.length) return 'No post is pinned, so there is nothing to describe.';
    const lines = idxs.map((i) => {
      const p = postAt(i);
      const h = histOf(i);
      const prg = pinProgress(i, pinnedAt);
      /* FIX-U25-F · "no captures" is a claim about the post. "series not read
         here" is a fact about this board, and it is the one that is true. */
      const span = !seriesKnown(i) ? 'capture series not read here'
        : h.length
          ? h.length + ' captures ' + h[0][0] + ' → ' + h[h.length - 1][0]
          : 'no captures';
      /* FIX-U25-L · `metric` is null when this board can state no figure; the
         line names that rather than printing an empty parenthetical. */
      return p.handle + ' (published ' + pubLabel(p) + ', '
        + (p.metric || 'no figure this board can state') + '): ' + span + ' — '
        + pinProgressText(prg, pinnedAt);
    });
    return statementOf(cfg)
      + (pinDate(cfg) ? ' PINNED AT ' + pinDateLabel(cfg) + '.' : ' NO PIN DATE IS RECORDED.')
      + ' A pin stamps the day you pin it and '
      + 'cannot be moved. '
      + 'PROGRESS is computed as the latest capture minus the nearest capture AT OR BEFORE the pin '
      + 'date, in the post’s OWN headline metric only. Views, likes and comments are different '
      + 'measurements and are never differenced across each other, so a post whose capture led with '
      + 'likes is measured in likes. It is a measured difference between two captures — not a rate, '
      + 'not a projection, and nothing is interpolated between them. '
      + 'THE WINDOWS DIFFER PER POST. These ' + idxs.length + ' posts were captured on their own '
      + 'schedules, so each row states its own two dates on its face rather than sharing one window: '
      + lines.join('; ') + '. '
      + 'Every date named above is a CAPTURE date except the published dates, which are labelled '
      + '“published”. A post with no capture history shows that as its state; no second point is '
      + 'invented from the headline figure, and nothing is drawn as flat. '
      /* FIX-U25-F · the gate, named in the ⓘ rather than dressed as a property
         of the posts. */
      + 'THE PER-POST CAPTURE SERIES IS NOT READ BY THIS BOARD. It exists in this product — the '
      + 'capture store keeps a time series per post and the post screen reads it — but it is a '
      + 'per-post read this board does not make, so every pin here states that gate rather than a '
      + 'change. That is not the same statement as “this post was captured once”, and none of these '
      + 'rows makes it. '
      + 'Thumbnails are not the posts’ own pictures — they are a tagged stand-in cover or the '
      + 'platform-tinted fallback, the same rule the posts strip follows.';
  },

  cat: 'Social',
  desc: 'Up to four captured posts kept in view, each with the change in its own metric since the '
    + 'day you pinned it.',

  /* B12 PRUNE: 1x1 and 2x1 removed. A pinned post is a PICTURE and a value; 61px
     of usable body held neither (the measured usable body at 1x1 was 14.6px),
     and the tile is 177px against an 81px budget at 2x1. The two surviving sizes
     are the two that can hold a portrait tile.
     RESTORE CRITERION (M2): a one-row size returns only with a picture-less form. */
  sizes: ['2x2', '1x2'],
  /* WAVE-B-3 · the declared size window (board.js §2c). Same shape as the posts
     strip and for the same reason: a pinned post is a PICTURE and a value, so
     `1x1` is a floor violation rather than a dense arrangement, and 2x2 is both
     the default and the ceiling this card is authored for. */
  defaultSize: '2x2',
  minSize: '1x2',
  maxSize: '2x2',

  cfgDefault() {
    const all = capturedPosts();
    return {
      posts: (all && all.length) ? [String(all[Math.min(4, all.length - 1)].i)] : [],
      style: 'tiles',
      pinnedAt: datasetDate(),
    };
  },
  cfgSchema: [
    {
      key: 'posts',
      label(cfg) { return 'Posts · ' + ((cfg && cfg.posts) || []).length + ' of 4 max'; },
      kind: 'multi',
      min: 1,
      max: 4,
      options() {
        const all = capturedPosts();
        if (!all || !all.length) {
          return [{
            v: '__none',
            lbl: 'No captured posts',
            disabled: true,
            reason: 'No post capture for ' + ws() + ' is in this dataset, so there is nothing to '
              + 'pin. The chip is shown rather than the row vanishing, because an empty control that '
              + 'says why is a fact and a missing control is a guess.',
          }];
        }
        return all.map((p) => ({
          v: String(p.i),
          lbl: p.handle + ' · ' + pubLabel(p),
          pre: platformBrandGlyph(p.bp, 10),
        }));
      },
    },
    {
      key: 'style',
      label: 'Presentation',
      kind: 'choice',
      options() {
        return [
          /* The list form needs two columns to be a list rather than a stack of
             fragments, so it is a 2x2 option only; the portrait tile is the tall
             size's whole reason to exist. */
          { v: 'list', lbl: 'List', allowed(sz) { return sz === '2x2'; } },
          { v: 'tiles', lbl: 'Tiles', allowed(sz) { return sz === '2x2' || sz === '1x2'; } },
        ];
      },
    },
    /* Last in the schema: its option list is the union of the SELECTED posts'
       capture dates, so it must see an already-normalised `posts`. */
    {
      key: 'pinnedAt',
      label: 'Pinned at · capture dates',
      kind: 'choice',
      options(item) {
        const idxs = (item && item.cfg && item.cfg.posts) || [];
        const dates = histDatesFor(idxs);
        const today = datasetDate();
        const opts = dates.filter((d) => d !== today).map((d) => ({ v: d, lbl: d }));
        if (today) opts.push({ v: today, lbl: today + ' · dataset date' });
        if (!dates.length) {
          opts.push({
            v: '__none',
            lbl: 'no capture dates',
            disabled: true,
            /* FIX-U25-F · the reason names the gate. "None of them has a
               capture history" would be a reading; none was taken. */
            reason: 'this board does not read the pinned posts’ capture series, so it holds no '
              + 'earlier capture date to pin to — only the dataset date this instance was created '
              + 'on. That is a gap in what this card reads, not a claim that the posts were '
              + 'captured once',
          });
        }
        return opts;
      },
    },
  ],

  /* B12 BUDGET — pinned-post.
       2x2 : 1–2 tiles (portrait thumb · handle · unbreakable date · metric) and
             one provenance line
       1x2 : exactly ONE portrait tile plus its meta — the best home for the
             template, and the shape the content actually is (A6).
     The 84px thumb in `.pprows` is not a rounding of 92: two 4:5 tiles plus the
     provenance line plus the `+N` row must SUM inside the 267px budget, and the
     `+N` affordance is load-bearing — it is the only route to the pins past the
     budget. */
  render(cfg, item) {
    /* FIX-U25-A · the four LANE states, each naming its own gate, before any
       branch that describes the dataset. A pin card that says the workspace has
       no captured posts while the read is still in flight is making a claim
       about data it has not seen. */
    const gate = postsLaneAbsent(item && item.size, LANE_LEAD);
    if (gate) return gate;
    const all = capturedPosts();
    if (!all) {
      return absentHere('captured posts',
        'A pin measures a captured post against its own earlier capture. No post capture for '
        + ws() + ' is in this dataset.',
        { workspace: ws(), size: item && item.size, stampIso: datasetDate() });
    }
    /* An EMPTY capture set is not an unpinned card. "Pick at least one in Edit
       widget" is an instruction that cannot be followed when there is nothing to
       pick, so the read-came-back-empty state says what is true instead. */
    if (!all.length) {
      return absentHere('captured posts',
        'A pin measures a captured post against its own earlier capture. The capture set for ' + ws()
        + ' was read and holds no posts, so there is nothing to pin — an empty capture set, not an '
        + 'unpinned card.',
        { workspace: ws(), size: item && item.size, stampIso: datasetDate() });
    }
    const idxs = selected(cfg);
    if (!idxs.length) {
      return noData('No post is pinned.',
        'Pick at least one in Edit widget. The card does not choose a post for you.',
        { size: item && item.size });
    }
    const size = (item && item.size) || '2x2';
    const style = (cfg && cfg.style === 'tiles') ? 'tiles' : 'list';
    const pinnedAt = pinDate(cfg);
    const cap = budget(item, { '2x2': 2, '1x2': 1 }, '2x2');
    const shown = idxs.slice(0, cap);
    const rest = idxs.length - shown.length;

    /* WAVE-B-1 · warm ONLY the pins this card draws (one or two), through the
       lane's own 4-deep queue. A pin card never asks for the strip's twelve —
       the two templates share the capture set and the cache, not a warm list. */
    warmPostCovers(shown.map((i) => {
      const p = postAt(i);
      return p ? p.coverUrl : null;
    }));

    const cells = shown.map((i) => {
      const p = postAt(i);
      const lat = pinLatest(i);
      /* `prg`, not `pr` — pr() is the face-prose formatter and this function
         needs both. */
      const prg = pinProgress(i, pinnedAt);
      const txt = pinProgressText(prg, pinnedAt);
      /* B4 — every capture date on this face is the display form and
         unbreakable. */
      /* FIX-U25-F · three sub-labels became four. "single capture" is a claim
         about the post's history; where the series was never read this board
         says so instead, and the figure keeps its own honest label — it is the
         post index's latest, which is a real capture. */
      const valSub = lat.at ? lat.metric + ' · capture ' + dspRaw(lat.at)
        : lat.hasHist === true ? lat.metric + ' · latest capture lacks this metric'
          : lat.hasHist === null ? lat.metric + ' · latest indexed capture'
            : lat.metric + ' · single capture';
      const txtDisp = txt.replace(/\d{4}-\d{2}-\d{2}/g, (m) => dspRaw(m));
      const value = exact(lat.v);
      return '<button class="ptile" type="button" data-action="pop" data-pop="post:'
          + escapeHtml(String(p.i)) + '" aria-expanded="false" aria-label="'
          + escapeHtml(getPlatformMeta(p.bp).name + ' ' + p.handle + ', published ' + pubLabel(p) + ', '
            + (value === null ? NO_FIGURE_ARIA : value + ' ' + valSub) + '. ' + txt
            + '. Show capture detail.') + '">'
        + postThumbHTML(p, style === 'tiles' ? 'grid' : 'list')
        + '<span class="pmeta">' + platformBrandGlyph(p.bp, 10) + ' ' + bidi(p.handle)
          + ' · published ' + pubFaceHTML(p) + '</span>'
        /* FIX-U25-L (CLOSED at FR-14 (d) / SD-BSET-2) · this board can now
           tell a captured zero from an unread likes count — mapCapturedPost
           in latest-posts.js presence-tests `p.likes != null`, and the shared
           adapter beneath it preserves null instead of coercing it to 0. A
           null still names the reader here rather than the collector
           (`value === null` below), because the reader genuinely never asked
           for a figure the collector may or may not have — but a captured
           zero is no longer collapsed into that same case. */
        + '<span class="pval">' + (value === null ? '<span>' + NO_FIGURE_FACE + '</span>'
          : escapeHtml(value) + ' <span>' + pr(valSub) + '</span>') + '</span>'
        + '<span class="ppp ' + pinProgressTone(prg) + '">' + pr(txtDisp) + '</span>'
        + '</button>';
    }).join('');

    const prov = size === '2x2'
      ? '<div class="ppprov">' + pr((pinDate(cfg) ? 'pinned ' + pinDateLabel(cfg) : pinDateLabel(cfg))
        + ' · each post is measured against its '
        + 'own captures, so the windows differ per row') + '</div>'
      : '';

    if (style !== 'tiles') {
      return '<div class="pplist">' + cells + '</div>' + prov
        + moreLink(rest, TO_CONTENT, 'pinned posts');
    }
    const cls = size === '1x2' ? 'ppone' : (shown.length > 1 ? 'pprows' : 'ppwide');
    return '<div class="' + cls + '">' + cells + '</div>' + prov
      + moreLink(rest, TO_CONTENT, 'pinned posts');
  },
});
