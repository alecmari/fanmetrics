// components/skeleton.js — shared route-loading skeleton.
//
// routeSkeleton() is shown instead of a terminal empty/unavailable card during
// the IPC round-trip when navigating to a new route (ctx.routeLoading === true).
// When the load completes the final render() replaces it with the real screen.
//
// PHASE-5 D2/D4: previously a single generic 3-block shape for EVERY caller
// regardless of what the loaded screen actually looks like — the shimmer
// footprint never matched the incoming layout, so the swap from skeleton to
// real content always felt like a layout jump. routeSkeleton(opts) now reads
// opts.archetype (a caller-supplied string, NOT derived by guessing from
// ctx.route — several routes share one route id across multiple sub-section
// shapes, e.g. Music's musicSection catalog/pitching/release, or Content's
// contentSection library/comments/post, so the CALL SITE is the only place
// that reliably knows which shape is about to load) and renders the matching
// archetype. An unknown/omitted archetype (or any value not in the map below)
// falls back to the ORIGINAL generic 3-block — every existing zero-arg
// routeSkeleton() call site keeps rendering exactly what it did before this
// change, byte-for-byte.
//
// Archetypes (each built from the shared .sk-block primitive — var(--sf-raised-2)
// + 1px var(--rule) hairline, no soft-shadow, no draw-in per L10):
//   'kpi-chart'    — a header + a row of KPI tiles + one large chart block.
//                    Matches screens whose loaded body opens with metric
//                    cards above a chart (Today, Music release/pitching).
//   'list-rows'    — a header + N flat list-row placeholders. Matches
//                    screens whose loaded body is primarily a vertical list
//                    (Posts/Content library, Timeline, Audience, Data).
//   'catalog-grid' — a header + a 2-column grid of card placeholders.
//                    Matches screens whose loaded body is a card grid
//                    (Music catalog).
//   (default)      — the original generic 3-block fallback. Used for any
//                    screen whose loaded shape doesn't cleanly fit the three
//                    named archetypes above (post-detail, export, admin,
//                    explore, etc.) and for any unrecognized archetype value.

// 1.9 Plan B, Task 18 (ruling R84): every archetype now draws the kit's
// static skeleton (components/kit/empty.js skeleton()) inside the unchanged
// root — `.sk-route` with role="status" and aria-label="Loading", which
// tests, core/route-cache.js's placeholder check and 10-skeleton.css key on.
// The root owns the live region; the kit blocks are aria-hidden and appear
// only after a short hold, so a fast load paints nothing but the root. The
// archetypes map onto kit kinds: kpi-chart → stats then a chart, list-rows →
// rows, catalog-grid → tiles, anything else → rows. The old .sk-block,
// .sk-kpi-row, .sk-list-rows and .sk-catalog-grid inner classes are no longer
// emitted here (no test or other partial needs them from this helper).
import { skeleton } from './kit/empty.js';

const ARCHETYPES = {
  'kpi-chart': () => skeleton({ kind: 'stat', rows: 3 }) + skeleton({ kind: 'chart' }),
  'list-rows': () => skeleton({ kind: 'rows', rows: 6 }),
  'catalog-grid': () => skeleton({ kind: 'tile', rows: 6 }),
};

export function routeSkeleton(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const build = Object.prototype.hasOwnProperty.call(ARCHETYPES, o.archetype) ? ARCHETYPES[o.archetype] : null;
  const body = build ? build() : skeleton({ kind: 'rows', rows: 4 });
  return `<div class="sk-route" role="status" aria-label="Loading">${body}</div>`;
}
