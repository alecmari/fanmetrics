'use strict';

// Capture window countdown overlay (PLAN-TEAM-SYNC U7, §3.4). Runs in its own
// sandboxed WebContentsView; it only knows what main pushes over
// captureOverlay.onState and answers with submit / keepGoing. Text is set with
// textContent only (no HTML from any source). Any real input that is not aimed
// at a button (a click on the scrim, a scroll, a key other than focus
// navigation) counts as "Keep going" in idle mode.

(function () {
  if (typeof document === 'undefined' || !window.captureOverlay) return;

  const $ = (id) => document.getElementById(id);
  const scrim = $('scrim');
  const arc = $('ov-arc');
  const count = $('ov-count');
  const kicker = $('ov-kicker');
  const title = $('ov-title');
  const body = $('ov-body');
  const live = $('ov-live');
  const keepBtn = $('ov-keep');
  const submitBtn = $('ov-submit');
  const R = 52;
  const C = 2 * Math.PI * R;
  arc.style.strokeDasharray = String(C);

  let st = null;
  let ticker = null;
  let lastSpoken = null;
  let busy = false;

  function remainingSec() {
    if (!st || !Number.isFinite(st.endsAt)) return 0;
    return Math.max(0, Math.ceil((st.endsAt - Date.now()) / 1000));
  }

  function paintTime() {
    const total = Math.max(1, Math.round((st && st.totalMs ? st.totalMs : 60000) / 1000));
    const left = remainingSec();
    count.textContent = String(left);
    arc.style.strokeDashoffset = String(C * (1 - Math.min(1, left / total)));
    // Announce at a calm cadence, not every second.
    if (left !== lastSpoken && (left === total || left === 30 || left === 10)) {
      lastSpoken = left;
      live.textContent = `${left} seconds left`;
    }
  }

  function setTheme(theme) {
    if (theme === 'dark' || theme === 'light') document.documentElement.setAttribute('data-theme', theme);
    else document.documentElement.removeAttribute('data-theme');
  }

  function render(next) {
    st = next && typeof next === 'object' ? next : null;
    busy = !!(st && st.busy);
    if (!st || !st.visible) {
      scrim.classList.remove('in');
      if (ticker) { clearInterval(ticker); ticker = null; }
      scrim.hidden = true;
      return;
    }
    setTheme(st.theme);
    const cap = st.mode === 'cap';
    document.documentElement.setAttribute('data-mode', cap ? 'cap' : 'idle');
    const label = String(st.serviceLabel || 'This');
    const artist = st.artistName ? ` for ${String(st.artistName)}` : '';
    if (cap) {
      kicker.textContent = 'Time limit';
      title.textContent = 'One minute left';
      body.textContent = `The ${label} capture${artist} closes at 40 minutes and discards anything not yet saved. Submit now to keep it.`;
      keepBtn.textContent = 'Not yet';
    } else {
      kicker.textContent = 'No activity for 4 minutes';
      title.textContent = 'Still capturing?';
      body.textContent = `The ${label} capture${artist} closes in a minute and discards anything not yet saved. Submit now to keep it.`;
      keepBtn.textContent = 'Keep going';
    }
    submitBtn.textContent = busy ? 'Submitting…' : 'Submit capture';
    submitBtn.disabled = busy;
    keepBtn.disabled = busy;
    const wasHidden = scrim.hidden;
    scrim.hidden = false;
    paintTime();
    if (!ticker) ticker = setInterval(paintTime, 250);
    if (wasHidden) {
      lastSpoken = null;
      // Next frame so the transition runs from the hidden state.
      requestAnimationFrame(() => { scrim.classList.add('in'); submitBtn.focus({ preventScroll: true }); });
    }
  }

  function keep() { if (!busy && st && st.visible) window.captureOverlay.keepGoing(); }

  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
    if (btn) {
      if (busy) return;
      if (btn.getAttribute('data-action') === 'submit') window.captureOverlay.submit();
      else keep();
      return;
    }
    // A click outside the card is real input: it dismisses in idle mode.
    if (st && st.mode !== 'cap' && !(e.target && e.target.closest && e.target.closest('#card'))) keep();
  });
  document.addEventListener('wheel', () => { if (st && st.mode !== 'cap') keep(); }, { passive: true });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { keep(); return; }
    if (['Tab', 'Enter', ' ', 'Shift', 'Meta', 'Control', 'Alt'].includes(e.key)) return;
    if (st && st.mode !== 'cap') keep();
  });

  window.captureOverlay.onState(render);
  window.captureOverlay.ready();
}());
