// help/print.js — the whole guide as ONE print-layout HTML document, for
// "Save guide as PDF". Pure: no DOM, no clock. The offscreen window that
// renders it has no app stylesheet, so the page carries its own small style
// block (light, high contrast, Letter-friendly). No script, no handler, no
// network reference: everything is escaped text and the bundled figures.
import { escapeHtml } from '../lib.js';
import { SECTIONS, articlesIn } from './index.js';
import { renderBody } from './markup.js';

const CSS = `
:root{--text:#1d1d1f;--text-2:#4a4a50;--rule:#d5d5da;--panel:#f5f5f7;--accent:#5b3fd1;--good:#1f7a3d;--paper:#ffffff}
*{box-sizing:border-box}
body{margin:0;font:11pt/1.5 -apple-system,"SF Pro Text",Helvetica,Arial,sans-serif;color:var(--text);background:var(--paper)}
.g-cover{padding:120px 0 60px;page-break-after:always}
.g-cover h1{font-size:30pt;margin:0 0 8px}
.g-cover p{color:var(--text-2);margin:4px 0;font-size:12pt}
.g-toc{margin:32px 0 0;padding:0;list-style:none}
.g-toc li{padding:3px 0;border-bottom:1px solid var(--rule)}
.g-sec{page-break-before:always}
.g-sec:first-of-type{page-break-before:auto}
h2{font-size:20pt;margin:0 0 14px;border-bottom:2px solid var(--accent);padding-bottom:6px}
.g-art{margin:0 0 22px;page-break-inside:avoid}
h3.g-title{font-size:14pt;margin:0 0 8px}
.hlp-p{margin:0 0 8px;max-width:62ch}
.hlp-h{font-size:12pt;margin:10px 0 4px}
.hlp-ui{font-weight:600}
.hlp-steps{list-style:none;padding:0;margin:8px 0}
.hlp-steps li{display:grid;grid-template-columns:26px 1fr;gap:8px;margin:0 0 6px;align-items:start}
.hlp-num-b{width:22px;height:22px;border-radius:50%;background:var(--accent);color:#fff;font:600 10pt/22px sans-serif;text-align:center}
.hlp-fig{margin:10px 0;padding:10px;background:var(--panel);border:1px solid var(--rule);border-radius:8px}
.hlp-fig figcaption{font-size:10pt;color:var(--text-2);margin-top:6px}
.hlp-svg{width:100%;height:auto;display:block}
.hlp-f-panel{fill:var(--paper);stroke:var(--rule)}
.hlp-f-side{fill:var(--panel);stroke:var(--rule)}
.hlp-f-card{fill:var(--paper);stroke:var(--rule)}
.hlp-f-chip{fill:var(--panel);stroke:var(--rule)}
.hlp-f-on{fill:#ebe7fb;stroke:var(--accent)}
.hlp-f-bar{fill:var(--rule)}
.hlp-f-arrow{fill:none;stroke:var(--accent);stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}
.hlp-t{font:600 13px sans-serif;fill:var(--text)}
.hlp-t2{font:13px sans-serif;fill:var(--text-2)}
.hlp-num{font:600 24px sans-serif;fill:var(--text)}
.hlp-good{font:600 13px sans-serif;fill:var(--good)}
.hlp-badge circle{fill:var(--accent)}
.hlp-badge text{font:700 13px sans-serif;fill:#fff}
`;

/** The full guide as a standalone HTML string. */
export function buildGuideHtml() {
  const toc = SECTIONS.map((s) => `<li>${escapeHtml(s.label)}</li>`).join('');
  const sections = SECTIONS.map((s) => {
    const arts = articlesIn(s.id).map((a) => `<section class="g-art"><h3 class="g-title">${escapeHtml(a.title)}</h3>${renderBody(a.body)}</section>`).join('');
    return `<section class="g-sec"><h2>${escapeHtml(s.label)}</h2>${arts}</section>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fanmetrics Guide</title><style>${CSS}</style></head><body>`
    + `<div class="g-cover"><h1>Fanmetrics Guide</h1><p>How to read the screens, what the signs mean, and what to do when something needs a look.</p><ul class="g-toc">${toc}</ul></div>`
    + `${sections}</body></html>`;
}
