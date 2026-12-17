// screens/explore/marker-link.js (relocated from screens/trends/marker-link.js,
// S2-X4: Explore replaces Trends+Compare) — placement-row ↔ chart-marker hover
// link.
//
// Hovering a row that carries data-marker-date (the placement-impact rows)
// highlights the matching chart element (chart-core's hit targets carry
// data-date when a chart is inspectable). One document-level delegated
// pointerover listener — the same survives-every-rerender pattern as
// components/chart-tooltip.js. initMarkerLink() is idempotent; explore/index.js
// calls it at registration time (guarded for non-DOM test environments).

let _inited = false;
let _lastDate = null;

function clearHot() {
  if (typeof document === 'undefined') return;
  for (const el of document.querySelectorAll('.marker-hot')) el.classList.remove('marker-hot');
}

function onOver(ev) {
  const t = ev.target;
  const row = t && typeof t.closest === 'function' ? t.closest('[data-marker-date]') : null;
  const date = row ? row.getAttribute('data-marker-date') : null;
  if (date === _lastDate) return;
  _lastDate = date;
  clearHot();
  if (!date) return;
  const esc = (window.CSS && typeof window.CSS.escape === 'function') ? window.CSS.escape(date) : date.replace(/"/g, '');
  for (const el of document.querySelectorAll(`.linechart [data-date="${esc}"]`)) {
    el.classList.add('marker-hot');
  }
}

export function initMarkerLink() {
  if (_inited || typeof document === 'undefined') return;
  _inited = true;
  document.addEventListener('pointerover', onOver, true);
}
