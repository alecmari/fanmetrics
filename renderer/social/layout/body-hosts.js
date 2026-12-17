// layout/body-hosts.js — the SHELL ↔ GLASS interface (DESIGN-1.6 §2.3 / §2.5;
// 2026-09-25 optimize-16 w1d).
//
// `#ambient` is the FIRST child of <body>, behind everything;
// `#scroll-edge` is the fixed scroll-edge band. Both are inert and
// aria-hidden, created once and never re-rendered (a render never touches
// <body>), so the ambient's crossfade and the band's opacity ramp are never
// reset by a commit. GLASS (96-glass.css, components/ambient.js) styles and
// runs them. `html[data-scrolled="1"]` past 4px is written by
// layout/scroll-engine.js (SCROLLED_AT = 4), which app.js boots after the
// first paint. The body is not interpolated into any markup here, and no
// string is.
export function ensureBodyHosts(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || !doc.body) return null;
  let ambient = doc.getElementById('ambient');
  if (!ambient) {
    ambient = doc.createElement('div');
    ambient.id = 'ambient';
    ambient.setAttribute('aria-hidden', 'true');
  }
  if (doc.body.firstChild !== ambient) doc.body.insertBefore(ambient, doc.body.firstChild);
  let edge = doc.getElementById('scroll-edge');
  if (!edge) {
    edge = doc.createElement('div');
    edge.id = 'scroll-edge';
    edge.setAttribute('aria-hidden', 'true');
    doc.body.appendChild(edge);
  }
  return { ambient, edge };
}

