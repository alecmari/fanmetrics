// screens/explore/audience/overview.js — the Audience OVERVIEW (release-18,
// owner-approved 2026-10-26: Apple Health's "Summary → detail").
//
// Three labelled groups of tiles (Growth · People · Engagement). A tile is ONE
// real <button> — icon, title, chevron, one headline figure, one finding
// sentence, and a decorative spark where the section already has the series —
// that opens the section as its own detail page (data-action="aud:open"). The
// accessible name is the title; the figure and the sentence are its
// description. A section with nothing to show keeps its tile, quieter, with
// plain words: the grid never shifts.
//
// The model is adapters/explore-audience-overview.js buildAudienceOverview();
// this file only draws it. Every string is escaped.
import { escapeHtml } from '../../../lib.js';
import { renderSpark } from '../../../components/chart-kernel.js';
import { vtName } from '../../../core/view-transitions.js';
import { AUD_GROUPS } from '../audience-tabs.js';

const e = escapeHtml;

const SVG = (body) => `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

/** One quiet line icon per tile (shape only; the title carries the meaning). */
export const TILE_ICONS = Object.freeze({
  followers: SVG('<circle cx="7.5" cy="7" r="2.6"/><path d="M2.8 16c.5-2.7 2.4-4.2 4.7-4.2s4.2 1.5 4.7 4.2"/><circle cx="14" cy="7.8" r="2"/><path d="M13.6 11.8c1.9.1 3.2 1.4 3.6 3.6"/>'),
  listeners: SVG('<path d="M3.5 13v-2.5a6.5 6.5 0 0 1 13 0V13"/><rect x="3" y="12" width="3.4" height="5" rx="1.2"/><rect x="13.6" y="12" width="3.4" height="5" rx="1.2"/>'),
  trends: SVG('<path d="M3 14.5 8 9.5l3 3 6-6.5"/><path d="M12.8 6H17v4.2"/>'),
  who: SVG('<circle cx="10" cy="6.6" r="3"/><path d="M4.2 17c.7-3.3 3-5.1 5.8-5.1s5.1 1.8 5.8 5.1"/>'),
  where: SVG('<circle cx="10" cy="10" r="7"/><path d="M3 10h14M10 3c2 2 2.9 4.4 2.9 7S12 15 10 17c-2-2-2.9-4.4-2.9-7S8 5 10 3Z"/>'),
  arrive: SVG('<path d="M3 10h9.5"/><path d="m9 6.2 3.8 3.8L9 13.8"/><path d="M15.5 3.5v13"/>'),
  say: SVG('<path d="M4 4.5h12a1.5 1.5 0 0 1 1.5 1.5v6.5A1.5 1.5 0 0 1 16 14H9l-4 3v-3H4a1.5 1.5 0 0 1-1.5-1.5V6A1.5 1.5 0 0 1 4 4.5Z"/>'),
});

const CHEV = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M4.5 2.8 7.7 6l-3.2 3.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const SPARK_W = 96;
const SPARK_H = 28;

// One structure for every tile (27-aud-overview.css): header row, then the
// body — a fixed figure row (figure | decorative spark, aria-hidden) over the
// finding, which is clamped to 3 lines and carries its full text as a title.
//
// data-id is the tile's identity for the shell's focus restore
// (core/scroll-keeper.js stableSelectorFor): without it, Back by click
// restored focus to the FIRST tile instead of the one the reader came from.
function tileHtml(t) {
  const id = e(t.id);
  const quiet = t.state !== 'ok';
  const spark = !quiet && t.spark
    ? renderSpark(t.spark.series, { window: t.spark.window, value: t.spark.value, width: SPARK_W, height: SPARK_H })
    : '';
  const fig = !quiet && t.value
    ? `<span class="aud-ot__v"><span class="aud-ot__n n">${e(t.value)}</span>${t.unit ? `<span class="aud-ot__u">${e(t.unit)}</span>` : ''}</span>`
    : '';
  return `<li class="aud-ov__cell">`
    + `<button type="button" class="aud-ot${quiet ? ' is-quiet' : ''}${t.state === 'error' ? ' is-error' : ''}" data-action="aud:open" data-detail="${id}" data-id="${id}"`
    + ` data-aud-open="${id}" aria-labelledby="aud-ot-${id}-t" aria-describedby="aud-ot-${id}-d"`
    + ` aria-keyshortcuts="Alt+${e(t.key)}"${vtName('audience', t.id, 'art', 'card')}>`
    + `<span class="aud-ot__top"><span class="aud-ot__ico" data-tile="${id}">${TILE_ICONS[t.id] || ''}</span>`
    + `<span class="aud-ot__t" id="aud-ot-${id}-t"${vtName('audience', t.id, 'title', 'card')}>${e(t.title)}</span>`
    + `<span class="aud-ot__chev">${CHEV}</span></span>`
    + `<span class="aud-ot__body" id="aud-ot-${id}-d">${fig}`
    + `<span class="aud-ot__f" title="${e(t.finding)}">${e(t.finding)}</span>`
    + (spark ? `<span class="aud-ot__spark">${spark}</span>` : '')
    + '</span></button></li>';
}

/**
 * renderOverviewGrid(model) → the three groups, each a heading and a list of
 * tiles. Groups and tiles keep their order whatever the data.
 */
export function renderOverviewGrid(model) {
  const tiles = (model && Array.isArray(model.tiles)) ? model.tiles : [];
  return '<div class="aud-ov">' + AUD_GROUPS.map((g) => {
    const mine = tiles.filter((t) => t.group === g.id);
    if (!mine.length) return '';
    return `<section class="aud-ov__group" data-aud-group="${e(g.id)}" data-n="${mine.length}" aria-labelledby="aud-g-${e(g.id)}">`
      + `<h2 class="aud-ov__gt" id="aud-g-${e(g.id)}">${e(g.label)}</h2>`
      + `<ul class="aud-ov__grid" role="list">${mine.map(tileHtml).join('')}</ul></section>`;
  }).join('') + '</div>';
}
