// components/xtabs-keys.js — F-2: the shared `.xtabs` tablist keyboard
// engine, lifted out of screens/music/xtabs-keys.js (A192) so every screen
// that emits the `.xtabs` component gets the same working tablist instead of
// re-deriving (or forgetting) the fix.
//
// HISTORY. A192 gave Music's `#music-xtabs` roving-tabindex + arrow-key
// behaviour via a Music-scoped module, deliberately NOT matching `.xtabs`
// generically because that would have reached into Content's tree
// (screens/content/filters.js's own `.xtabs`) from a Music-only fix and
// changed a surface the unit hadn't verified. That module's header logged
// the general fix as an owner question rather than smuggling it in. F-2 is
// that follow-up: Content emits the identical `.xtabs` markup pattern
// (`role="tablist"` + `role="tab"` children) with the identical defect, so
// the engine now lives here — one implementation, every `.xtabs` consumer
// wired it up idempotently from its own screen boot (the cross-screen-
// installer ruling); since 1.9 Task 8a app.js also starts it once at boot,
// so it is armed on every route whichever screen opens first).
//
// SCOPE. The listener only acts inside an element that is BOTH `.xtabs` AND
// `role="tablist"` — the two together are this component's own contract, not
// a coincidence of one screen's markup, so scoping on them (rather than an
// id) is exactly as narrow as the original id-scoped version while covering
// every screen that emits the real component instead of just the first one
// that got a fix.
//
// PATTERN: WAI-ARIA Authoring Practices, "Tabs with Manual Activation":
// arrows/Home/End MOVE FOCUS only and WRAP (unlike core/roving-tabindex.js's
// no-wrap chart-point posture — a tablist's own siblings are a closed,
// ordered set where wrapping is the APG's own recommendation, not a random
// jump). Activation is Enter/Space on the focused tab.
//
// ACTIVATION IS TWO-PATH, discovered live on the rig proving THIS unit
// (F-2): Music's tabs are real `<button>` elements (screens/music/view.js's
// `_subnav()`), so the browser's own native Enter/Space-activates-a-button
// behaviour already fires the click that `music-subnav-select` answers —
// nothing to add. Content's tabs are `<span class="tab" role="tab">`
// (screens/content/filters.js's `renderViewTabs()`, matching the artifact's
// own CONTENT-CALENDAR.html:720-722 element choice verbatim, L1) — a span
// gets NO free activation from the browser, and app.js's own D-38 Enter/Space
// bridge (the general non-button `[data-action]` activator) is scoped to
// `role="button"` only, not `role="tab"`, so a focused Content tab could be
// arrowed onto but never SELECTED by keyboard — arrow-key navigation with a
// dead activation key is not a working tablist, just a differently-broken
// one. Rather than retarget app.js (outside this unit's writable scope) or
// change Content's element choice away from what the artifact draws (L1),
// this engine answers Enter/Space itself for exactly the case native
// activation does NOT already cover: a focused `[role="tab"]` inside an
// `.xtabs[role="tablist"]` that is not already a native interactive element.
// `el.click()` synthesizes a real bubbling click, which app.js's existing
// delegated `document` click listener (`bindEvents()`) routes through the
// SAME `dispatch()` a mouse click would — one activation code path,
// keyboard or pointer, exactly as the D-38 precedent this mirrors.

// 1.9 Plan B, Task 8a (ruling R45): the engine also acts inside the K2 kit
// segmented control (components/kit/segmented.js), a `.kit-seg` with
// `role="tablist"` and real <button role="tab"> children. The kit control
// does not take the `.xtabs` class (that would bring the old look with it);
// the selector names both. Its tabs are buttons, so Enter / Space already
// activate natively and only the arrows, Home and End come from here. The
// engine is started once at app boot (app.js initSocialApp) as well as by the
// screens that called it before, so a kit control on any screen gets keys.
export const TABLIST_SELECTOR = '.xtabs[role="tablist"], .kit-seg[role="tablist"]';

// 1.9 Plan B, Task 11 (K5, A11Y-02): the same listener gives a mounted kit
// action menu (components/kit/menu.js, a `.kit-menu` with role="menu" and
// real <button role="menuitem"> rows) its keys: Up and Down move and wrap,
// Home and End jump, disabled rows (aria-disabled="true") and dividers are
// skipped, and the roving tabindex keeps the menu one tab stop. Enter and
// Space are native (the rows are buttons). The caller opens, places and
// closes the menu; this only moves focus inside it.
export const MENU_SELECTOR = '[role="menu"].kit-menu';

let _inited = false;

const NATIVE_ACTIVATION_TAGS = new Set(['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA']);

/**
 * initXtabsKeys() — one idempotent, bubble-phase keydown listener for EVERY
 * `.xtabs[role="tablist"]` and `.kit-seg[role="tablist"]` on the page,
 * current or future. app.js's initSocialApp() starts it once at boot (1.9
 * Task 8a), so it covers every route from the first paint. The screens that
 * called it from their own load() before (Content) still do; the call is
 * idempotent and those calls are now redundant, not what arms the engine.
 */
export function initXtabsKeys() {
  if (_inited || typeof document === 'undefined') return;
  _inited = true;
  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const el = document.activeElement;
    if (!el || typeof el.closest !== 'function') return;

    // Activation: Enter/Space on a focused tab that ISN'T already a native
    // interactive element (see header). A native <button>/<a> tab already
    // got its click from the browser's own default action before this
    // listener runs — re-clicking it here would double-fire the handler.
    if (event.key === 'Enter' || event.key === ' ') {
      if (el.getAttribute('role') !== 'tab') return;
      if (NATIVE_ACTIVATION_TAGS.has(el.tagName)) return;
      const owner = el.closest(TABLIST_SELECTOR);
      if (!owner) return;
      event.preventDefault();
      if (typeof el.click === 'function') el.click();
      return;
    }

    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End')
      && el.getAttribute('role') === 'menuitem') {
      const menuEl = el.closest(MENU_SELECTOR);
      if (menuEl) { moveInMenu(event, menuEl, el); return; }
    }

    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight'
      && event.key !== 'Home' && event.key !== 'End') return;
    const list = el.closest(TABLIST_SELECTOR);
    if (!list) return;
    let tabs;
    try {
      tabs = Array.from(list.querySelectorAll('[role="tab"]'));
    } catch (_) {
      return;
    }
    const cur = tabs.indexOf(el);
    if (cur === -1 || tabs.length < 2) return;
    let next = cur;
    if (event.key === 'ArrowRight') next = (cur + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (cur - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else next = tabs.length - 1;
    if (next === cur) return;
    event.preventDefault();
    // Roving tabindex is maintained here as focus moves, so the DOM never
    // disagrees with what the next render will paint.
    for (let i = 0; i < tabs.length; i += 1) {
      if (tabs[i] && typeof tabs[i].setAttribute === 'function') {
        tabs[i].setAttribute('tabindex', i === next ? '0' : '-1');
      }
    }
    if (typeof tabs[next].focus === 'function') tabs[next].focus();
  });
}

// Up / Down (wrapping), Home / End inside a kit menu; the enabled rows only.
function moveInMenu(event, menuEl, el) {
  let all;
  try {
    all = Array.from(menuEl.querySelectorAll('[role="menuitem"]'));
  } catch (_) {
    return;
  }
  const rows = all.filter((r) => r.getAttribute('aria-disabled') !== 'true');
  if (!rows.length) return;
  const cur = rows.indexOf(el);
  let next;
  if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = rows.length - 1;
  else if (cur === -1) next = event.key === 'ArrowUp' ? rows.length - 1 : 0;
  else if (event.key === 'ArrowDown') next = (cur + 1) % rows.length;
  else next = (cur - 1 + rows.length) % rows.length;
  event.preventDefault();
  for (const r of all) {
    if (r && typeof r.setAttribute === 'function') r.setAttribute('tabindex', r === rows[next] ? '0' : '-1');
  }
  if (typeof rows[next].focus === 'function') rows[next].focus();
}
