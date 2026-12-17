// help/markup.js — the guide's tiny safe markup.
//
// An article body is an array of blocks, never HTML:
//   ['h', text]                a heading
//   ['p', text]                a paragraph
//   ['steps', [text, …]]       numbered steps
//   ['figure', key]            one bundled figure (help/figures.js)
// Inline, the only syntax is **Button name**, which quotes a label exactly as
// it appears in the app. Everything is escaped FIRST; the bold marker is then
// turned into <strong>, so article text can never inject markup.
import { escapeHtml } from '../lib.js';
import { figureHtml } from './figures.js';

const BOLD = /\*\*([^*]+?)\*\*/g;

/** Escaped inline text with **bold** turned into <strong class="hlp-ui">. */
export function inline(text) {
  return escapeHtml(String(text == null ? '' : text)).replace(BOLD, '<strong class="hlp-ui">$1</strong>');
}

/** The plain words of a string (markers removed) — for search and word counts. */
export function plain(text) {
  return String(text == null ? '' : text).replace(BOLD, '$1');
}

/** Every label an article quotes in **bold**. */
export function quotedLabels(body) {
  const out = [];
  for (const b of Array.isArray(body) ? body : []) {
    const texts = b[0] === 'steps' ? b[1] : (b[0] === 'p' || b[0] === 'h' ? [b[1]] : []);
    for (const t of texts) for (const m of String(t).matchAll(BOLD)) out.push(m[1]);
  }
  return out;
}

/** The searchable plain text of a body. */
export function bodyText(body) {
  const parts = [];
  for (const b of Array.isArray(body) ? body : []) {
    if (b[0] === 'steps') parts.push(...b[1].map(plain));
    else if (b[0] === 'p' || b[0] === 'h') parts.push(plain(b[1]));
  }
  return parts.join(' ');
}

/** Render a body. Unknown block kinds are dropped, never passed through. */
export function renderBody(body) {
  return (Array.isArray(body) ? body : []).map((b) => {
    switch (b[0]) {
      case 'h': return `<h3 class="hlp-h">${inline(b[1])}</h3>`;
      case 'p': return `<p class="hlp-p">${inline(b[1])}</p>`;
      case 'steps':
        return `<ol class="hlp-steps">${b[1].map((t, i) => `<li><span class="hlp-num-b" aria-hidden="true">${i + 1}</span><span class="hlp-step">${inline(t)}</span></li>`).join('')}</ol>`;
      case 'figure': return figureHtml(b[1]);
      default: return '';
    }
  }).join('');
}
