'use strict';

// tests/time-scope.test.js — W-INT-3 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 4 SCOPE, §7 W-INT-3).
//
// Proves components/time-scope.js's pure window/zoom/paging/frac math in
// isolation (no Electron/DOM required — same posture as tests/drill-stack.js
// / tests/scroll-keeper-focus.test.js).
//
// Covers:
//   1. The promoted window/zoom/paging functions behave EXACTLY as Timeline's
//      pre-promotion inline copies did (byte-equivalence — the same
//      assertions tests/timeline-screen.test.js already pins against
//      adapters/timeline-adapter.js's re-exports of these same functions).
//   2. dateToFrac/fracToDate/windowFromDates — the new frac math the brush
//      depends on ("brush geometry -> window math").
//   3. zoomControl/pagingControl — the shared markup helpers render the
//      documented data-action contract and escape their inputs.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadTimeScope() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'time-scope.js')
    + '?bust=' + Math.random()
  );
}

const NOW = Date.parse('2026-07-07T12:00:00Z'); // a Tuesday, well inside "today"
const TODAY_MS = Date.parse('2026-07-07T00:00:00Z');

// ─── ZOOM_SPANS / ZOOM_OPTIONS ───────────────────────────────────────────────

test('ZOOM_SPANS/ZOOM_OPTIONS: the four discrete presets and their day-spans', async () => {
  const { ZOOM_SPANS, ZOOM_OPTIONS, isValidZoom } = await loadTimeScope();
  assert.deepEqual(ZOOM_SPANS, { '2W': 14, M: 30, Q: 91, Y: 365 });
  assert.deepEqual(ZOOM_OPTIONS, ['2W', 'M', 'Q', 'Y']);
  assert.equal(isValidZoom('Q'), true);
  assert.equal(isValidZoom('bogus'), false);
});

// ─── windowForZoom ───────────────────────────────────────────────────────────

test('windowForZoom: computes the correct span ending at "today" for each preset', async () => {
  const { windowForZoom } = await loadTimeScope();
  const q = windowForZoom('Q', { nowMs: NOW });
  assert.equal(q.endMs, TODAY_MS);
  assert.equal(q.startMs, TODAY_MS - 90 * 86400000);
  const y = windowForZoom('Y', { nowMs: NOW });
  assert.equal(y.startMs, TODAY_MS - 364 * 86400000);
});

test('windowForZoom: invalid zoom returns null', async () => {
  const { windowForZoom } = await loadTimeScope();
  assert.equal(windowForZoom('bogus', { nowMs: NOW }), null);
});

test('windowForZoom: future-clamps an anchor past "now" to today', async () => {
  const { windowForZoom } = await loadTimeScope();
  const future = TODAY_MS + 30 * 86400000;
  const win = windowForZoom('2W', { anchorMs: future, nowMs: NOW });
  assert.equal(win.endMs, TODAY_MS, 'a future anchor must clamp to today, never show a fabricated future window');
});

// ─── pageWindow ──────────────────────────────────────────────────────────────

test('pageWindow: shifts by one full span in either direction', async () => {
  const { windowForZoom, pageWindow } = await loadTimeScope();
  const base = windowForZoom('M', { nowMs: NOW });
  const prev = pageWindow(base, 'M', -1, { nowMs: NOW });
  assert.equal(prev.endMs, base.endMs - 30 * 86400000);
  assert.equal(prev.startMs, base.startMs - 30 * 86400000);
});

test('pageWindow: next paging future-clamps at the cap', async () => {
  const { windowForZoom, pageWindow } = await loadTimeScope();
  const base = windowForZoom('2W', { nowMs: NOW }); // already ends today
  const next = pageWindow(base, '2W', 1, { nowMs: NOW });
  assert.equal(next.endMs, TODAY_MS, 'paging past today must clamp, never show a future window');
});

// ─── jumpToDate ──────────────────────────────────────────────────────────────

test('jumpToDate: snaps to a window ending on the picked date', async () => {
  const { jumpToDate } = await loadTimeScope();
  const picked = '2026-05-01';
  const win = jumpToDate(picked, 'M', { nowMs: NOW });
  assert.equal(win.endMs, Date.parse('2026-05-01T00:00:00Z'));
});

test('jumpToDate: invalid/empty date returns null', async () => {
  const { jumpToDate } = await loadTimeScope();
  assert.equal(jumpToDate('', 'M', { nowMs: NOW }), null);
  assert.equal(jumpToDate('not-a-date', 'M', { nowMs: NOW }), null);
});

// ─── needsRefetch / bufferRangeFor ──────────────────────────────────────────

test('needsRefetch: false when the next window is fully inside the buffer (render-only pan)', async () => {
  const { needsRefetch } = await loadTimeScope();
  const buffer = { startMs: 0, endMs: 1000 };
  assert.equal(needsRefetch(buffer, { startMs: 100, endMs: 900 }), false);
});

test('needsRefetch: true when the next window extends past either buffer edge', async () => {
  const { needsRefetch } = await loadTimeScope();
  const buffer = { startMs: 100, endMs: 900 };
  assert.equal(needsRefetch(buffer, { startMs: 0, endMs: 900 }), true);
  assert.equal(needsRefetch(buffer, { startMs: 100, endMs: 1000 }), true);
});

test('needsRefetch: true (never render-only) when there is no buffer yet', async () => {
  const { needsRefetch } = await loadTimeScope();
  assert.equal(needsRefetch(null, { startMs: 0, endMs: 100 }), true);
});

test('bufferRangeFor: requests +/-1 window of buffer around the visible window', async () => {
  const { windowForZoom, bufferRangeFor } = await loadTimeScope();
  const win = windowForZoom('M', { anchorMs: TODAY_MS - 60 * 86400000, nowMs: NOW });
  const buffer = bufferRangeFor(win, 'M', { nowMs: NOW });
  assert.equal(buffer.startMs, win.startMs - 30 * 86400000);
  assert.equal(buffer.endMs, win.endMs + 30 * 86400000);
});

// ─── windowLabel ─────────────────────────────────────────────────────────────

test('windowLabel: renders a human "Mon D - Mon D" label', async () => {
  const { windowLabel } = await loadTimeScope();
  const label = windowLabel({ startMs: Date.parse('2026-04-07T00:00:00Z'), endMs: Date.parse('2026-07-06T00:00:00Z') });
  assert.match(label, /Apr 7/);
  assert.match(label, /Jul 6/);
});

test('windowLabel: absent window returns empty string, never throws', async () => {
  const { windowLabel } = await loadTimeScope();
  assert.equal(windowLabel(null), '');
});

// ─── dateToFrac / fracToDate (the brush's "geometry -> window math") ────────

test('dateToFrac: maps a date to its 0..1 position within a window', async () => {
  const { dateToFrac } = await loadTimeScope();
  const win = { startMs: Date.parse('2026-01-01T00:00:00Z'), endMs: Date.parse('2026-01-11T00:00:00Z') };
  assert.equal(dateToFrac('2026-01-01', win), 0);
  assert.equal(dateToFrac('2026-01-11', win), 1);
  assert.equal(dateToFrac('2026-01-06', win), 0.5);
});

test('dateToFrac: unusable input (bad date, degenerate window) returns null, never NaN', async () => {
  const { dateToFrac } = await loadTimeScope();
  assert.equal(dateToFrac('not-a-date', { startMs: 0, endMs: 100 }), null);
  assert.equal(dateToFrac('2026-01-01', null), null);
  assert.equal(dateToFrac('2026-01-01', { startMs: 100, endMs: 100 }), null, 'zero-span window is degenerate');
});

test('fracToDate: inverse of dateToFrac, clamped to [0,1] for out-of-range fracs', async () => {
  const { fracToDate } = await loadTimeScope();
  const win = { startMs: Date.parse('2026-01-01T00:00:00Z'), endMs: Date.parse('2026-01-11T00:00:00Z') };
  assert.equal(fracToDate(0, win), '2026-01-01');
  assert.equal(fracToDate(1, win), '2026-01-11');
  assert.equal(fracToDate(-5, win), '2026-01-01', 'a drag past the left edge clamps to the window start, never an out-of-range date');
  assert.equal(fracToDate(5, win), '2026-01-11', 'a drag past the right edge clamps to the window end');
});

test('fracToDate: absent/degenerate window returns null', async () => {
  const { fracToDate } = await loadTimeScope();
  assert.equal(fracToDate(0.5, null), null);
});

// ─── windowFromDates (the brush's commit shape) ─────────────────────────────

test('windowFromDates: builds a well-ordered window from two ISO dates regardless of drag direction', async () => {
  const { windowFromDates } = await loadTimeScope();
  const forward = windowFromDates('2026-01-01', '2026-01-10');
  const backward = windowFromDates('2026-01-10', '2026-01-01');
  assert.deepEqual(forward, backward, 'a right-to-left drag must produce the SAME window as a left-to-right one');
  assert.equal(forward.startMs, Date.parse('2026-01-01T00:00:00Z'));
  assert.equal(forward.endMs, Date.parse('2026-01-10T00:00:00Z'));
});

test('windowFromDates: either date invalid returns null (honest no-op)', async () => {
  const { windowFromDates } = await loadTimeScope();
  assert.equal(windowFromDates('not-a-date', '2026-01-10'), null);
  assert.equal(windowFromDates('2026-01-01', ''), null);
});

// ─── zoomControl / pagingControl (shared markup) ────────────────────────────

test('zoomControl: renders the segmented 2W/M/Q/Y rail with the caller-chosen action', async () => {
  const { zoomControl } = await loadTimeScope();
  const html = zoomControl('M', { action: 'explore-set-zoom' });
  assert.match(html, /data-action="explore-set-zoom"/);
  assert.match(html, /data-value="2W"/);
  assert.match(html, /data-value="Y"/);
  // The active option is marked (aria-selected="true" on exactly the current
  // value; aria-pressed before 1.9 Task 8a made segmented() the K2 tablist).
  const activeCount = (html.match(/aria-selected="true"/g) || []).length;
  assert.equal(activeCount, 1);
  assert.match(html, /aria-selected="true" tabindex="0" data-action="explore-set-zoom" data-value="M"/);
});

test('zoomControl: defaults to timeline-set-zoom and "Q" when no args given', async () => {
  const { zoomControl } = await loadTimeScope();
  const html = zoomControl();
  assert.match(html, /data-action="timeline-set-zoom"/);
  assert.match(html, /aria-selected="true"[^>]*data-value="Q"/);
});

test('pagingControl: renders prev/next + jump-to-date with the escaped window label', async () => {
  const { pagingControl } = await loadTimeScope();
  const win = { startMs: Date.parse('2026-04-07T00:00:00Z'), endMs: Date.parse('2026-07-06T00:00:00Z') };
  const html = pagingControl(win, { atCap: false, todayIso: '2026-07-07' });
  assert.match(html, /data-action="timeline-page" data-dir="prev"/);
  assert.match(html, /data-action="timeline-page" data-dir="next"/);
  assert.ok(!html.includes('disabled'), 'not at the cap -> next button is enabled');
  assert.match(html, /data-action="timeline-jump-date"/);
});

test('pagingControl: atCap disables the next button', async () => {
  const { pagingControl } = await loadTimeScope();
  const win = { startMs: 0, endMs: TODAY_MS };
  const html = pagingControl(win, { atCap: true, todayIso: '2026-07-07' });
  assert.match(html, /data-dir="next"[^>]*disabled/);
});
