/* css-loader.js — Fanmetrics renderer reset.
 *
 * The old renderer has been intentionally removed from the active app path.
 * We now load a single canonical stylesheet bundle sourced from the
 * checked-in Fanmetrics redesign reference.
 */
(function () {
  var head = document.head;
  var stylesheetHref = 'social/styles.css';

  // Keep the bundle discoverable by the preload scanner. The static link in
  // index.html starts the 1.9 MB fetch before this script (and before the app
  // module) executes. The fallback is intentionally retained for embedders or
  // older harnesses that load this file without the current document shell.
  // In the normal document this only configures/reuses the existing node; it
  // must never append a second copy of the canonical stylesheet.
  function isCanonicalStylesheet(link) {
    if (!link) return false;
    var declaredHref = '';
    var resolvedHref = '';
    try {
      declaredHref = (typeof link.getAttribute === 'function' && link.getAttribute('href')) || '';
      resolvedHref = link.href || '';
    } catch (_) {
      resolvedHref = link.href || '';
    }
    // Prefer the authored value: accepting an arbitrary absolute URL merely
    // because it ends in the same filename would silently reuse an unexpected
    // stylesheet. The resolved form is only needed for DOM shims that expose
    // .href but not getAttribute().
    if (declaredHref) return declaredHref === stylesheetHref;
    return resolvedHref === stylesheetHref
      || (typeof resolvedHref === 'string' && /(?:^|\/)social\/styles\.css$/.test(resolvedHref));
  }

  var el = null;
  try {
    el = document.getElementById && document.getElementById('social-stylesheet');
  } catch (_) {
    el = null;
  }
  if (!isCanonicalStylesheet(el) && head && typeof head.querySelectorAll === 'function') {
    var links = head.querySelectorAll('link[rel="stylesheet"]');
    for (var i = 0; i < links.length; i += 1) {
      if (isCanonicalStylesheet(links[i])) {
        el = links[i];
        break;
      }
    }
  }
  if (!isCanonicalStylesheet(el)) {
    el = document.createElement('link');
    el.id = 'social-stylesheet';
    el.rel = 'stylesheet';
    el.href = stylesheetHref;
    head.appendChild(el);
  }

  // Mark the platform so styles can reserve room for macOS traffic lights
  // when the native title bar is hidden. Kept in this already-loaded file
  // (instead of an inline <script>) so it doesn't violate the renderer CSP.
  try {
    var p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    document.documentElement.dataset.platform = /mac/i.test(p) ? 'mac' : (/win/i.test(p) ? 'win' : 'other');
  } catch (_) {
    document.documentElement.dataset.platform = 'other';
  }

  // E-04: pre-paint theme flash fix. index.html + Electron backgroundColor both
  // hardcode the dark bg (#0d1117) but the default theme is light. applyTheme()
  // runs only on DOMContentLoaded, so light-theme users see a black flash.
  // Read sa_theme from localStorage synchronously here (earliest-loading script,
  // runs in <head> before the body paints) and set dataset.mode + background-color
  // so the very first frame already matches the user's saved preference.
  //
  // PORT · U-02: these two literals are the ONE place the substrate is named
  // outside the token system, so they have to move when the substrate moves.
  // --bg is now bridged onto the ratified --sf-base rung, so the pre-paint
  // frame tracks that: light oklch(96.4% .0045 91) = #f4f3f0 (warm paper),
  // dark oklch(15% .012 264) = #090b10 (slate). Opaque hex, so the pre-paint
  // frame stays indistinguishable from the post-applyTheme frame.
  // Nothing else about this block changes: it still only reads sa_theme and
  // sets dataset.mode + a background colour.
  try {
    var raw = localStorage.getItem('sa_theme');
    var savedTheme = raw ? JSON.parse(raw) : null;
    var mode = (savedTheme && typeof savedTheme.mode === 'string') ? savedTheme.mode : 'light';
    // Resolve 'system' using the prefers-color-scheme media query.
    if (mode === 'system') {
      mode = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }
    document.documentElement.dataset.mode = (mode === 'dark') ? 'dark' : 'light';
    // 1.6 four modes: Dusk (lighter slate) and Midnight (near-black, stored as
    // dark + darkTone 'midnight') each paint their own pre-paint ground so the
    // first frame never flashes the other dark.
    var midnight = savedTheme && savedTheme.darkTone === 'midnight';
    if (mode === 'dark' && midnight) document.documentElement.dataset.tone = 'midnight';
    document.documentElement.style.backgroundColor = (mode === 'dark') ? (midnight ? '#050507' : '#0f1217') : '#f4f3f0';
    // F-30c · THE INK, not just the ground. index.html's fallback style names a
    // dark substrate AND near-white ink, because the window opens dark. Only
    // the ground was being corrected here, so a light-theme boot painted warm
    // paper and then wrote #e6edf3 text onto it — invisible until the
    // stylesheet resolved. These two hexes are the sRGB resolution of --text on
    // each side (00-base.css: light oklch(20% .0135 260), dark
    // oklch(96% .006 260)), so the pre-paint ink is the same ink the tokens
    // land on rather than an approximation that shifts at swap.
    document.documentElement.style.color = (mode === 'dark') ? '#eff2f6' : '#12161c';
  } catch (_) {
    // localStorage unavailable or JSON malformed — leave the existing dark bg.
  }
})();
