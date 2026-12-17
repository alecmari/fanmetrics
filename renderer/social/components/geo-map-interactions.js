// components/geo-map-interactions.js — CSP-compliant geo-map interactivity.
//
// Wires zoom/pan/pin interactivity for every element carrying
// [data-geo-map-id] found in `root` (default: document). Called after each
// render (via MutationObserver in app.js, same pattern as chart-anim.js).
//
// Replaces the old inline <script type="module"> emitted from
// renderGeoMapScript in view.js, which was blocked by the renderer's strict
// `script-src 'self'` CSP.
//
// Idempotency / leak prevention
// ─────────────────────────────
// • Each map element is marked `data-geo-bound="1"` on first init. Because
//   app.js replaces the entire #app innerHTML on every render the node is
//   ALWAYS fresh — but the guard still protects if initGeoMaps is ever called
//   twice against the same node (e.g. during testing or partial re-mounts).
// • Window-level mousemove/mouseup listeners are installed at most ONCE, via a
//   module-level flag. All drag state is also module-level so there is no per-
//   init closure growth. No listener count ever grows across re-renders.
//
// Pin data transport
// ──────────────────
// The view writes city data into `data-geo-pins` on the map element, escaped
// via escapeHtml() (all <, >, ", & entities). This module reads it back with
// JSON.parse(el.dataset.geoPins). The round-trip is safe because:
//   1. The attribute contains only entity-encoded text — no raw `<script` can
//      survive the HTML attribute parser. No regex guard needed.
//   2. JSON.parse does not interpret HTML; the decoded string is plain JSON.
//
// Custom-event contract (handlers.js)
// ─────────────────────────────────────
// handlers.js dispatches two custom events on the .geo-svg element:
//   geo:zoom-country  { detail: { country: <name> } }  — zoom to country bbox
//   geo:reset-zoom                                      — restore k=1, tx=0, ty=0
// Both are wired here (same logic as the old inline script).

const VW = 760;
const VH = 388;

// Module-level drag state — shared across all map instances; at most one map
// can be dragged at a time. Window listeners are installed once.
let _dragTarget = null; // { svg, stage, k ref, tx ref, ty ref, ox, oy, otx, oty }
let _windowListenersInstalled = false;

function _installWindowListeners() {
  if (_windowListenersInstalled) return;
  _windowListenersInstalled = true;

  window.addEventListener('mousemove', (e) => {
    if (!_dragTarget) return;
    const { svg, applyTransform, ox, oy } = _dragTarget;
    const rect = svg.getBoundingClientRect();
    const scl = VW / rect.width;
    const dx = e.clientX * scl - ox;
    const dy = e.clientY * scl - oy;
    const [cx, cy] = _clampTx(
      _dragTarget.otx + dx,
      _dragTarget.oty + dy,
      _dragTarget.k,
    );
    _dragTarget.tx = cx;
    _dragTarget.ty = cy;
    applyTransform(cx, cy, _dragTarget.k, svg, svg.querySelector('.geo-stage'));
  });

  window.addEventListener('mouseup', () => { _dragTarget = null; });
}

function _clampTx(nx, ny, nk) {
  const w = VW * nk;
  const h = VH * nk;
  const cx = Math.min(0, Math.max(VW - w, nx));
  const cy = Math.min(0, Math.max(VH - h, ny));
  return [cx, cy];
}

function _applyTransform(tx, ty, k, svg, stage) {
  if (!stage) return;
  stage.setAttribute('transform', `translate(${tx},${ty}) scale(${k})`);
  svg.dataset.geoK  = k;
  svg.dataset.geoTx = tx;
  svg.dataset.geoTy = ty;
}

// Get or create the shared .geo-hover-label element inside .geo-map.
// The label is shared between country hover and city pin hover so there is
// only ever one tooltip visible at a time.
function _getOrCreateLabel(el) {
  let label = el.querySelector('.geo-hover-label');
  if (!label) {
    label = document.createElement('div');
    label.className = 'geo-hover-label';
    label.innerHTML = '<span class="gh-country"></span><span class="gh-listeners"></span>';
    el.appendChild(label);
  }
  return label;
}

// Wire country path hover: listen on the SVG for mouseover/mouseleave on
// path[data-has="1"] elements (event delegation — no per-path listeners).
// Listener count is looked up from the side panel's .countrybar elements,
// which carry a data-country attribute that matches the path's data-country.
function _wireCountryHover(el, svg) {
  const label       = _getOrCreateLabel(el);
  const countryEl   = label.querySelector('.gh-country');
  const listenersEl = label.querySelector('.gh-listeners');

  // Look up the side panel for this map's container (sibling .geo-side).
  const geoLayout = el.closest('.geo-layout');
  const sidePanel = geoLayout && geoLayout.querySelector('.geo-side');

  svg.addEventListener('mouseover', (e) => {
    const path = e.target.closest('path[data-has="1"]');
    if (!path) {
      // Moved to ocean/background — hide any visible label.
      label.classList.remove('visible');
      return;
    }
    const name = path.dataset.country || '';
    countryEl.textContent = name;

    // Find the matching countrybar in the side panel for listener count.
    let listenersText = '';
    if (sidePanel && name) {
      const bar = sidePanel.querySelector(`.countrybar[data-country="${CSS.escape(name)}"]`);
      if (bar) {
        const cvEl = bar.querySelector('.cv');
        if (cvEl) {
          // Pull just the number part (first text node), not the %-pct span.
          const firstNode = cvEl.firstChild;
          if (firstNode && firstNode.nodeType === Node.TEXT_NODE) {
            listenersText = firstNode.textContent.trim();
          }
        }
      }
    }
    listenersEl.textContent = listenersText ? `${listenersText} listeners` : '';
    label.classList.add('visible');
  });

  svg.addEventListener('mouseleave', () => { label.classList.remove('visible'); });
}

function _wireMap(el) {
  // Mark immediately — guard against double-bind.
  el.dataset.geoBound = '1';

  const svg   = el.querySelector('.geo-svg');
  const stage = svg && svg.querySelector('.geo-stage');
  if (!svg || !stage) return;

  // Restore persisted state from attributes (written by previous render pass).
  let k  = Math.min(10, Math.max(1, parseFloat(svg.dataset.geoK  || '1') || 1));
  let tx = parseFloat(svg.dataset.geoTx || '0') || 0;
  let ty = parseFloat(svg.dataset.geoTy || '0') || 0;
  _applyTransform(tx, ty, k, svg, stage);

  const apply = (ntx, nty, nk) => {
    tx = ntx; ty = nty; k = nk;
    _applyTransform(tx, ty, k, svg, stage);
  };

  // Animated transition to a target transform: rAF-interpolated (~340ms,
  // cubic ease-out) so country zoom / reset reads as camera motion instead of
  // a jump cut. Wheel zoom and drag stay instant (they're already continuous).
  // prefers-reduced-motion → instant jump. A new animation (or any instant
  // apply) cancels the in-flight one via the generation counter.
  let _animGen = 0;
  const animateTo = (ntx, nty, nk) => {
    _animGen++;
    const reduced = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof requestAnimationFrame !== 'function') { apply(ntx, nty, nk); return; }
    const gen = _animGen;
    const from = { tx, ty, k };
    const dur = 340;
    const start = performance.now();
    const easeOut = (t) => 1 - Math.pow(1 - t, 3);
    const step = (now) => {
      if (gen !== _animGen) return; // superseded
      const t = Math.min(1, (now - start) / dur);
      const e = easeOut(t);
      apply(
        from.tx + (ntx - from.tx) * e,
        from.ty + (nty - from.ty) * e,
        from.k  + (nk  - from.k)  * e,
      );
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  // ── Wheel zoom: center on cursor ───────────────────────────────────────
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    _animGen++; // cancel any in-flight camera animation — user took control
    const rect  = svg.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * (VW / rect.width);
    const my = (e.clientY - rect.top)  * (VH / rect.height);
    const delta = e.deltaY < 0 ? 1.15 : (1 / 1.15);
    const nk    = Math.min(10, Math.max(1, k * delta));
    const scale = nk / k;
    const nx    = mx - scale * (mx - tx);
    const ny    = my - scale * (my - ty);
    const [cx, cy] = _clampTx(nx, ny, nk);
    apply(cx, cy, nk);
  }, { passive: false });

  // ── Drag-to-pan ────────────────────────────────────────────────────────
  svg.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    _animGen++; // cancel any in-flight camera animation — user took control
    const rect = svg.getBoundingClientRect();
    const scl  = VW / rect.width;
    // Install once-only window listeners before setting _dragTarget.
    _installWindowListeners();
    _dragTarget = {
      svg,
      stage,
      applyTransform: (ntx, nty, nk, s, st) => _applyTransform(ntx, nty, nk, s, st),
      ox: e.clientX * scl,
      oy: e.clientY * scl,
      otx: tx,
      oty: ty,
      k,   // live ref — read via _dragTarget.k inside mousemove
      tx,
      ty,
    };
    e.preventDefault();
  });

  // ── On-map +/− buttons ─────────────────────────────────────────────────
  el.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action="geo-zoom-in"],[data-action="geo-zoom-out"]');
    if (!btn) return;
    e.stopPropagation();
    const VW2 = VW / 2, VH2 = VH / 2;
    const nk = btn.dataset.action === 'geo-zoom-in'
      ? Math.min(10, k * 1.5)
      : Math.max(1,  k / 1.5);
    const scale = nk / k;
    const nx = VW2 - scale * (VW2 - tx);
    const ny = VH2 - scale * (VH2 - ty);
    const [cx, cy] = _clampTx(nx, ny, nk);
    animateTo(cx, cy, nk);
  });

  // ── geo:zoom-country — zoom to country bounding box ────────────────────
  svg.addEventListener('geo:zoom-country', (e) => {
    const name = e.detail && e.detail.country;
    if (!name) return;
    const paths = svg.querySelectorAll(`[data-country="${CSS.escape(name)}"]`);
    if (!paths.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of paths) {
      try {
        const bb = p.getBBox();
        if (bb.width === 0 && bb.height === 0) continue;
        minX = Math.min(minX, bb.x);     minY = Math.min(minY, bb.y);
        maxX = Math.max(maxX, bb.x + bb.width); maxY = Math.max(maxY, bb.y + bb.height);
      } catch (_) { /* getBBox unavailable outside browser layout */ }
    }
    if (!isFinite(minX)) return;
    const pad = 20;
    const bw  = maxX - minX + pad * 2;
    const bh  = maxY - minY + pad * 2;
    const nk  = Math.min(10, Math.max(1.5, Math.min(VW / bw, VH / bh)));
    const [cx, cy] = _clampTx(
      VW / 2 - nk * (minX + (maxX - minX) / 2),
      VH / 2 - nk * (minY + (maxY - minY) / 2),
      nk,
    );
    animateTo(cx, cy, nk);
  });

  // ── geo:reset-zoom ─────────────────────────────────────────────────────
  svg.addEventListener('geo:reset-zoom', () => { animateTo(0, 0, 1); });

  // ── Country path hover label ───────────────────────────────────────────
  // Show a floating tooltip with the country name and listener count when
  // hovering a path[data-has="1"]. The label element is shared with the city
  // pin hover (wired in _wireHoverLabel after pins load). We create it here
  // early so country hover works even before the async pin load resolves.
  _wireCountryHover(el, svg);

  // ── City pins: resolve through the gazetteer, project + append <circle> ─
  _loadPins(el, svg, stage);

  // ── Auto-zoom to the stamped selection ─────────────────────────────────
  // Every render replaces the SVG (transform state included), so the VIEW
  // stamps the selected country on data-geo-selected and the fresh map zooms
  // itself here — survives the async re-render that ate the old post-render
  // dispatch. rAF waits one frame so getBBox has layout.
  const selected = el.dataset.geoSelected;
  if (selected && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      try {
        svg.dispatchEvent(new CustomEvent('geo:zoom-country', { detail: { country: selected } }));
      } catch (_) { /* CustomEvent unavailable outside the renderer */ }
    });
  }
}

async function _loadPins(el, svg, stage) {
  // Pin data was written into data-geo-pins as escapeHtml(JSON.stringify(...)).
  // The HTML attribute parser decodes the entities back to plain JSON text, so
  // JSON.parse receives valid JSON with no `</script`-breakout risk.
  let pinData;
  try {
    const raw = el.dataset.geoPins;
    if (!raw) return;
    pinData = JSON.parse(raw);
  } catch (_) { return; }

  if (!Array.isArray(pinData) || !pinData.length) return;

  try {
    // 2026-09-24 optimize-16 (U1 item 48): one city dataset. This used to build
    // its own index over data/world-cities.js; it now asks the map instrument's
    // resolver (GeoNames gazetteer via resolve-city.js, state- and
    // country-scoped), so no surface can place a city somewhere another puts it.
    const { whenCityIndexReady, cityLatLon } = await import('./geo-map.js');
    await whenCityIndexReady();
    const matched = [];
    for (const c of pinData) {
      if (!c) continue;
      const ll = cityLatLon({ name: c.name, code: c.countryCode || null, region: c.region || null });
      if (ll) matched.push({ ...c, lat: ll[0], lng: ll[1] });
    }
    if (!matched.length) return;

    const maxL  = Math.max(...matched.map((c) => c.listenersRaw || 0), 1);
    // Limit to top-20 cities — more than that creates visual clutter that
    // competes with the choropleth. Long-tail cities appear in the side panel.
    const top20 = matched.slice(0, 20);
    const NS    = 'http://www.w3.org/2000/svg';
    const g     = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'geo-pins');

    top20.forEach((city, idx) => {
      const [cx, cy] = _proj(city.lat, city.lng);
      if (cx < 0 || cx > VW || cy < 0 || cy > VH) return;
      // Size pins proportionally but cap smaller (max r=6 instead of 8) so
      // they read as point markers rather than blobs that obscure the choropleth.
      const r      = Math.max(2, Math.min(6, 2 + 4 * Math.sqrt((city.listenersRaw || 0) / maxL)));
      const circle = document.createElementNS(NS, 'circle');
      circle.setAttribute('cx',    cx.toFixed(1));
      circle.setAttribute('cy',    cy.toFixed(1));
      circle.setAttribute('r',     r.toFixed(1));
      circle.setAttribute('class', 'geo-pin');
      // Stagger the entry animation so pins fade in one-by-one rather than all
      // at once — makes the render feel polished. The CSS animation is defined
      // in 20-release-detail.css; this inline style only sets the delay.
      circle.style.animationDelay = `${(idx * 40)}ms`;
      // textContent on <title> is always safe — the SVG parser does not
      // execute scripts inside it and textContent does not parse HTML.
      const tip = document.createElementNS(NS, 'title');
      const regionStr = city.region ? (', ' + city.region) : '';
      tip.textContent = city.name + regionStr + ' — ' + (city.listeners || '') + ' listeners';
      circle.appendChild(tip);
      // Store display data for the hover label (read in _wireHoverLabel).
      circle._geoCity = {
        name: city.name + (city.region ? ', ' + city.region : ''),
        listeners: city.listeners || '',
      };
      g.appendChild(circle);
    });

    stage.appendChild(g);

    // Wire the hover label after pins are in the DOM.
    _wireHoverLabel(el, svg, g);
  } catch (_) { /* gazetteer unavailable (tests / SSR) — no pins, honestly */ }
}

// Render a floating tooltip label above the map when hovering city pins.
// Uses pointer-events: none on pins, so we watch mousemove on the svg and
// hit-test via elementFromPoint instead.
function _wireHoverLabel(el, svg, pinsGroup) {
  // Use the shared label element (may already exist from _wireCountryHover).
  const label       = _getOrCreateLabel(el);
  const countryEl   = label.querySelector('.gh-country');
  const listenersEl = label.querySelector('.gh-listeners');

  // Collect all pin circles with metadata.
  const pins = Array.from(pinsGroup.querySelectorAll('circle.geo-pin'));

  // Hit-test: find the nearest pin within a threshold radius (in SVG units).
  // Because pins have pointer-events:none, we compute distance ourselves.
  const HIT_RADIUS_SVG = 12; // SVG units

  svg.addEventListener('mousemove', (e) => {
    const rect  = svg.getBoundingClientRect();
    const scaleX = VW / rect.width;
    const scaleY = VH / rect.height;
    const k  = parseFloat(svg.dataset.geoK  || '1') || 1;
    const tx = parseFloat(svg.dataset.geoTx || '0') || 0;
    const ty = parseFloat(svg.dataset.geoTy || '0') || 0;
    // Mouse in SVG viewport coords.
    const mx = (e.clientX - rect.left) * scaleX;
    const my = (e.clientY - rect.top)  * scaleY;
    // Transform to stage (world) coords.
    const wx = (mx - tx) / k;
    const wy = (my - ty) / k;

    let best = null, bestDist = HIT_RADIUS_SVG;
    for (const pin of pins) {
      if (!pin._geoCity) continue;
      const px = parseFloat(pin.getAttribute('cx')) || 0;
      const py = parseFloat(pin.getAttribute('cy')) || 0;
      const dist = Math.sqrt((wx - px) ** 2 + (wy - py) ** 2);
      if (dist < bestDist) { bestDist = dist; best = pin; }
    }

    if (best && best._geoCity) {
      // Safe to set textContent — _geoCity was built from textContent of <title>
      // (trusted city db), not from arbitrary user input.
      countryEl.textContent   = best._geoCity.name;
      listenersEl.textContent = best._geoCity.listeners
        ? `${best._geoCity.listeners} listeners` : '';
      label.classList.add('visible');
    } else {
      label.classList.remove('visible');
    }
  });

  svg.addEventListener('mouseleave', () => { label.classList.remove('visible'); });
}

// Equirectangular projection: lat/lng → 760×388 viewport.
function _proj(lat, lng) {
  const x = (lng + 180) * (VW / 360);
  const y = (85 - lat) * (VH / 170);
  return [x, y];
}

/**
 * Scan `root` for all [data-geo-map-id] elements that haven't been bound yet
 * and wire each one with zoom/pan/pin interactivity.
 *
 * Idempotent: elements already marked `data-geo-bound="1"` are skipped.
 * Safe to call after every render.
 *
 * @param {Document|Element} [root=document]
 */
export function initGeoMaps(root) {
  const ctx = root || (typeof document !== 'undefined' ? document : null);
  if (!ctx || typeof ctx.querySelectorAll !== 'function') return;

  const maps = ctx.querySelectorAll('[data-geo-map-id]:not([data-geo-bound])');
  for (const el of maps) {
    _wireMap(el);
  }

  // The proportional-symbol world map is a different surface with a different
  // refusal (see components/geo-map.js) and its own binding flag, so it is a
  // second scan rather than a branch inside the first.
  initWorldMaps(ctx);
}

/**
 * Scan `root` for containers holding a `.wmap` (unit U-14's proportional-symbol
 * world map) and wire hover-read-out / click-pin on each unbound one.
 *
 * Riding on `initGeoMaps` means `app.js`'s existing post-render MutationObserver
 * lights these up with no change to the router or the shell — both of which are
 * other units' files this wave.
 *
 * The module is loaded on demand: `geo-map.js` pulls in ~270 KB of Equal Earth
 * land geometry, and a route with no map must not pay for it at boot.
 *
 * Idempotent, and safe where the module is unavailable (tests / no DOM).
 *
 * @param {Document|Element} [root=document]
 */
export function initWorldMaps(root) {
  const ctx = root || (typeof document !== 'undefined' ? document : null);
  if (!ctx || typeof ctx.querySelectorAll !== 'function') return;

  const hosts = ctx.querySelectorAll('[data-wmap]');
  if (!hosts.length) return;

  const pending = [];
  for (const wmap of hosts) {
    const host = wmap.parentElement;
    if (!host || host.dataset == null || host.dataset.wmapBound) continue;
    pending.push(host);
  }
  if (!pending.length) return;

  import('./geo-map.js')
    .then(({ wireWorldMap }) => { for (const host of pending) wireWorldMap(host); })
    .catch(() => { /* geo-map unavailable (tests / SSR) — the map still renders */ });
}
