// screens/music/pop-keys.js — Music's ⓘ content-key registry (port unit U-40).
//
// U-10's contract: a screen's `screens/<screen>/pop-keys.js` calls
// registerPopKeys ONCE at import time (screens/music/index.js imports this
// module for that side effect). Duplicate registration THROWS by design, so a
// second screen can never quietly take one of these keys.
//
// The three builders below hold the CAVEATS the rail's numbers need in order
// to be honest at all — they are not decoration:
//
//   music:catalog-total   A27 / H-10. The rail footer prints ONE number made
//                         by adding lifetime totals across releases AND across
//                         services whose captures are not simultaneous and
//                         whose definitions of "a stream" differ. That sum is
//                         legitimate ONLY as an explicitly-labelled
//                         ORIENTATION total, and this is where it says so.
//   music:momentum        The three bands and their exact thresholds, plus the
//                         reason an unmeasured week shows no badge instead of
//                         a flat one.
//   music:staleness       Where the stale marks come from — each platform's
//                         OWN last capture against the dataset clock. The
//                         artifact hardcoded both the date and the platform
//                         list; this states the live rule so a reader can tell
//                         the difference.
//
// No DOM, no await, no window.api, no wall clock. Every string ships through
// U-10's own escaping builders (popKicker/popBody/popMeta).

import { registerPopKeys, popKicker, popBody, popMeta } from '../../components/popover-content.js';
import { MOMENTUM_SURGE, MOMENTUM_RISE, SVC_COMPLETE_DAYS, SVC_LAGGING_DAYS } from '../../adapters/music-adapter.js';

/* B226 (POLISH ITER-1, L10) · the release-scoped pitching header's denominator
   reconciliation. It used to render as a 60-word paragraph in the content
   plane, immediately under four stat tiles that restated the same four counts
   the split bar below already carried — the same fact in four registers inside
   340px (DESIGN-STANDARD §7, one primary focus per state; §10, denominators
   named ONCE). The tiles are gone and the sentence moved here, behind the ⓘ
   this grammar already uses for exactly this job.
   The key is a PREFIX key with the counts encoded as args (the `xev:` pattern
   from explore/evidence.js) because these numbers are per-release: nothing is
   computed here that the header did not already compute — the builder only
   re-states the arguments it was handed. */
const _n = (s) => {
  const v = Number(s);
  return Number.isFinite(v) ? v : 0;
};

registerPopKeys({
  // music:pitch-denom:<submissions>:<detailed>:<accepted>:<rejected>:<pending>
  'music:pitch-denom:': (rest) => {
    const [subs, det, acc, rej, pend] = String(rest || '').split(':').map(_n);
    const decided = acc + rej;
    const lines = [];
    if (subs !== det) {
      lines.push(`${subs} submissions are on record for this release; ${det} of them have captured details.`
        + ' Accepted, Pending, Rejected, the status split, the service lanes and the list below all count'
        + ` those ${det}.`);
    }
    if (decided !== det) {
      lines.push(`The header's rate is ${acc} of the ${decided} decided (accepted + rejected);`
        + ` the ${pend} still pending ${pend === 1 ? 'is' : 'are'} in the split but not in that rate.`);
    }
    if (!lines.length) {
      lines.push(`Every one of these ${det} submissions has captured details and a decision,`
        + ' so all three denominators on this surface are the same number.');
    }
    return popKicker('Denominators')
      + lines.map((l) => popBody(l)).join('')
      + popMeta('Read off the captured submissions for this release — no figure here is estimated, and an undecided pitch is never counted as a refused one.');
  },

  'music:catalog-total': () => popKicker('Orientation total')
    + popBody('The sum of every live release’s lifetime figure, across every service that reported one.')
    + popMeta('Not a like-for-like measurement: the contributing captures are not simultaneous, and each service defines a stream differently. Use it to orient, not to compare against a single service’s number.'),

  'music:momentum': () => popKicker('Momentum')
    + popBody(`Each release’s own weekly gain, anchored on that release’s latest capture — not on today’s date. Above ${MOMENTUM_SURGE} is a surge, above ${MOMENTUM_RISE} a rise, anything else flat.`)
    + popMeta('A release with no prior capture inside the window carries no badge at all. Its movement is unmeasured, which is a different fact from a movement of zero.'),

  'music:staleness': () => popKicker('Capture freshness')
    + popBody(`Each service is graded against its own last capture: within ${SVC_COMPLETE_DAYS} days complete, within ${SVC_LAGGING_DAYS} days lagging, beyond that failing.`)
    + popMeta('Measured against the newest capture in this dataset, never against the clock on this machine. A fresh capture clears the mark on its own.'),
});
