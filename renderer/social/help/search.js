// help/search.js — the guide's search. Pure: no DOM.
//
// Ranking is a strict order, not a blend: an article whose TITLE matches the
// query beats one matching only a keyword, which beats one matching only its
// body. Every word of the query must match somewhere (AND). Within a tier the
// article with more matching words comes first, then one whose title LEADS with
// the word, then the guide's own order.
import { bodyText } from './markup.js';

const words = (s) => String(s == null ? '' : s).toLowerCase().match(/[a-z0-9⌘⌥]+/g) || [];

/** Lower-cased query words (empty for a blank query). */
export function queryWords(q) { return words(q); }

function has(hay, w) { return hay.some((h) => h.startsWith(w)); }

/**
 * searchArticles(articles, query) → [{ article, tier, hits }] best first.
 * `articles` must already be in guide order. A blank query returns [].
 */
export function searchArticles(articles, query) {
  const qs = queryWords(query);
  if (!qs.length) return [];
  const out = [];
  articles.forEach((article, order) => {
    const title = words(article.title);
    const kw = (article.keywords || []).flatMap(words);
    const body = words(bodyText(article.body));
    let t = 0; let k = 0; let b = 0; let lead = 0;
    for (const w of qs) {
      const inT = has(title, w);
      if (title.length && title[0].startsWith(w)) lead = 50; // the title's own first word
      const inK = has(kw, w);
      const inB = has(body, w);
      if (!inT && !inK && !inB) return; // AND
      if (inT) t += 1; else if (inK) k += 1; else b += 1;
    }
    out.push({ article, order, score: t * 10000 + k * 100 + b + lead, tier: t ? 'title' : (k ? 'keyword' : 'body') });
  });
  out.sort((x, y) => (y.score - x.score) || (x.order - y.order));
  return out.map(({ article, tier, score }) => ({ article, tier, score }));
}
