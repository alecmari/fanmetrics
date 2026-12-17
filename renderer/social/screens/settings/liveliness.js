// screens/settings/liveliness.js — the one `set-liveliness` handler (1.9 Plan
// B, Task 9, rulings R36 and R53).
//
// The Liveliness slider (components/kit/liveliness.js livelinessControl) is
// drawn by the Customizer, Settings › Appearance and the appearance panel.
// All three reach this handler: it is in Settings' merged `actions` map,
// which screens/settings/index.js registers GLOBALLY (registerActions), so the
// dispatcher finds it on every route the Customizer sheet or the appearance
// panel can open over.
//
// The app's dispatcher (app.js) sends a range's `click`, `input` and `change`
// here. A native range fires `input` at each step of a drag or an arrow key
// (with step 1, each one is a stop) and `change` once when the drag ends (or
// once per key press).
//   input   apply in place: html[data-motion], and the slider's own
//           aria-valuetext, fill (--val), readout and current tick. Nothing
//           is saved and nothing is rebuilt, so focus and the drag survive.
//   change  save once and keep the in-memory profile in step with the stored
//           one (ctx.profile is app.js `state.profile`; the sidebar toggle
//           re-applies it, so a stale copy used to put Motion back to
//           Standard). setMotion() writes the store, applies it, marks the
//           appearance "Custom", remembers it for this display and tells the
//           other surfaces. Then one repaint, and focus back on the slider.
//           ONE: Settings' appearance listener (sections/appearance.js)
//           re-renders on every committed write once Settings has rendered,
//           so the save runs inside commitWithoutSurfaceRender() and this
//           handler's own ctx._render() is the only one, on every route.
//   click   nothing (a range's click is not a commit).

import { LIVELINESS_STOPS, motionIdAt } from '../../components/kit/liveliness.js';
import { setMotion } from '../../components/appearance-panel.js';
import { commitWithoutSurfaceRender } from './sections/appearance.js';

/**
 * paintLiveliness(input, index) — the slider's state in place, during a drag.
 * Tolerant of a partial node (tests and a slider mid-rebuild).
 */
export function paintLiveliness(input, index) {
  const stop = LIVELINESS_STOPS[index];
  if (!stop || !input) return;
  if (typeof input.setAttribute === 'function') input.setAttribute('aria-valuetext', stop.label);
  const wrap = typeof input.closest === 'function' ? input.closest('.kit-slider') : null;
  if (!wrap) return;
  if (wrap.style && typeof wrap.style.setProperty === 'function') {
    wrap.style.setProperty('--val', String(index / (LIVELINESS_STOPS.length - 1)));
  }
  const out = typeof wrap.querySelector === 'function' ? wrap.querySelector('.kit-slider__out') : null;
  if (out) out.textContent = stop.label;
  const ticks = typeof wrap.querySelectorAll === 'function' ? wrap.querySelectorAll('.kit-slider__tick') : [];
  Array.prototype.forEach.call(ticks, (t, i) => { if (t.classList) t.classList.toggle('is-at', i === index); });
}

function indexOf(target) {
  const n = Number(target && target.value);
  if (!Number.isFinite(n)) return -1;
  return Math.min(LIVELINESS_STOPS.length - 1, Math.max(0, Math.round(n)));
}

function refocus(id, hadFocus) {
  if (!hadFocus || !id || typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  const el = document.getElementById(id);
  if (el && el !== document.activeElement && typeof el.focus === 'function') el.focus({ preventScroll: true });
}

export const livelinessActions = {
  'set-liveliness': (target, ctx, eventType) => {
    const index = indexOf(target);
    if (index < 0) return;
    const motionId = motionIdAt(index);

    if (eventType === 'input') {
      if (typeof document !== 'undefined' && document.documentElement && document.documentElement.dataset) {
        document.documentElement.dataset.motion = motionId;
      }
      paintLiveliness(target, index);
      return;
    }
    if (eventType !== 'change') return;

    const hadFocus = typeof document !== 'undefined' && document.activeElement === target;
    const id = target.id;
    if (ctx) ctx.profile = { ...(ctx.profile || {}), motionId };
    commitWithoutSurfaceRender(() => setMotion(motionId));
    if (ctx) {
      if (ctx.customizer) ctx.customizer.dirty = true;
      if (typeof ctx._render === 'function') ctx._render();
    }
    refocus(id, hadFocus);
  },
};
