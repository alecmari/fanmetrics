// screens/explore/answer-register.js — E-2, THE ONE-ANSWER REGISTER.
//
// S9-EXPLORE-REDESIGN.md §1 E-2: "Every settled investigation leads with one
// sentence that answers the question, and that sentence is answer.js's
// sentence." This module is the RENDER half of that law and nothing else — it
// composes no copy of its own. Hand it the answer object a family's own
// derivation returned (`growthAnswer(raw, params)`, `liftAnswer(raw, params)`,
// …) and it paints the register:
//
//   value        <h2 class="xf-headline">  the sentence
//                <p  class="xf-figure">    the figure + its unit line
//   unanswerable <h2 class="xf-headline">  the sentence (an honest "no" IS an
//                <p  class="xf-subline">   answer — E-7) + the typed why
//
// WHY THE ELEMENTS ARE FLAT SIBLINGS AND NOT WRAPPED IN A CONTAINER.
// 20-explore.css centres a canvas whose only content is the answer through
// `:has(> .xf-subline:last-child)` on `.xcanvas-inner` — a direct-child
// selector. A wrapper would silently kill that rule and the unanswerable state
// would drift to the top-left of an empty pane. The register is a REGISTER, not
// a component: it owns the voice, not a box.
//
// THE ONE FRAUNCES ANCHOR. `.xf-headline` (22-explore-fam.css) is the only
// display-face step in the Investigations canvas and every family now reaches
// it through this function, so "one anchor per screen" holds by construction
// rather than by five files agreeing.
//
// PURE STRING RENDER. Imports lib.js only — never a family, never answer.js,
// so it can be imported from inside a family module without closing a cycle.

import { escapeHtml, formatFullNumber } from '../../lib.js';
import { finiteNum } from '../../lib/typed-null.js';

/**
 * The figure, formatted. `signed` answers print their sign (a gain and a loss
 * are different facts and ± is how the register says "measured, and zero").
 * A non-finite figure returns null so the caller can drop the line rather than
 * print `NaN` — there is no formatting of a number that does not exist.
 */
export function answerFigureText(ans) {
  if (!ans || ans.kind !== 'value') return null;
  const n = finiteNum(ans.val);
  if (n === null) return null;
  if (!ans.signed) return formatFullNumber(n);
  const sign = n > 0 ? '+' : n < 0 ? '−' : '±';
  return sign + formatFullNumber(Math.abs(n));
}

/**
 * renderAnswerRegister(ans) → HTML string.
 *
 * `ans` is the answer shape (answer-shape.js). A null/malformed answer renders
 * NOTHING rather than an empty heading — a headline with no sentence in it is
 * the blank canvas E-7 forbids, and the family's own typed-absent block is
 * already the correct render for "there is no answer object yet".
 */
export function renderAnswerRegister(ans, opts = {}) {
  if (!ans || typeof ans !== 'object' || !ans.sentence) return '';
  const head = `<h2 class="xf-headline">${escapeHtml(String(ans.sentence))}</h2>`;
  if (ans.kind === 'unanswerable') {
    // E-7: the reason travels with the "no", in the same register, always
    // present. `why` is required by the shape; a record that somehow lost it
    // still gets the sentence rather than a bare heading over nothing.
    const why = ans.why ? String(ans.why) : '';
    return head + (why ? `<p class="xf-subline xf-subline--why">${escapeHtml(why)}</p>` : '');
  }
  const fig = answerFigureText(ans);
  // U13 (SCREEN-ANATOMY-17 §2): headline + figure (+ the one grounding line a
  // family passes as `meta`, trusted HTML) share ONE header band, never loose
  // lines on the page background.
  const meta = opts && opts.meta ? `<p class="xf-band-meta">${opts.meta}</p>` : '';
  if (fig === null) return `<header class="xf-band">${head}${meta}</header>`;
  const unit = ans.unit ? String(ans.unit) : '';
  return '<header class="xf-band">' + head
    + '<p class="xf-figure">'
    + `<span class="xf-figure-n">${escapeHtml(fig)}</span>`
    + (unit ? `<span class="xf-figure-u">${escapeHtml(unit)}</span>` : '')
    + '</p>' + meta + '</header>';
}

/**
 * withFoot(panelHtml, notesHtml) — fold exclusion/limit notes INTO the result
 * panel as its foot (SCREEN-ANATOMY-17 §3). With no panel to hold them, the
 * notes get a panel of their own rather than sitting on the background.
 * Both arguments are trusted HTML built by the caller from escaped parts.
 */
export function withFoot(panelHtml, notesHtml) {
  const panel = panelHtml || '';
  if (!notesHtml) return panel;
  const foot = `<div class="xf-foot">${notesHtml}</div>`;
  if (panel.endsWith('</section>')) return panel.slice(0, -'</section>'.length) + foot + '</section>';
  return panel + `<section class="xf-panel xf-panel--notes" aria-label="Notes">${foot}</section>`;
}
