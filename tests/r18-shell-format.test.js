'use strict';
// release-18 shell unit — regional number format (lib/passport-format.js
// setFormatLocale), the one Intl relative-time ladder (fmtRelative), the
// shared 60 s ticker (core/relative-time.js), the duplicate ladders it
// replaced, and the event sheet's Central-day pin (kept, on purpose).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const R = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);
const read = (p) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', p), 'utf8');

const NOW = Date.parse('2026-10-26T18:00:00Z'); // 1:00 PM Central
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const MIN = 60_000;
const HR = 60 * MIN;
const DAY = 24 * HR;

// ── locale ─────────────────────────────────────────────────────────────────

test('locale: en-US by default; unusable tags fall back to en-US', async () => {
  const K = await import(R('lib/passport-format.js'));
  try {
    assert.equal(K.formatLocale(), 'en-US');
    for (const bad of [null, undefined, '', '   ', 42, 'not a locale!!', {}]) {
      assert.equal(K.resolveFormatLocale(bad), 'en-US', String(bad));
    }
    assert.equal(K.setFormatLocale('zz-@@'), 'en-US');
  } finally { K.setFormatLocale('en-US'); }
});

test('locale: numbers group and point for the region; compact keeps K/M/B; digits stay Latin', async () => {
  const K = await import(R('lib/passport-format.js'));
  try {
    assert.equal(K.fmtCount(36802), '36,802');
    assert.equal(K.fmtCompact(36802), '36.8K');
    assert.equal(K.fmtPct(2.43), '2.4%');

    assert.equal(K.setFormatLocale('de-DE'), 'de-DE');
    assert.equal(K.fmtCount(36802), '36.802');
    assert.equal(K.fmtCount(1234.5), '1.234,5');
    assert.equal(K.fmtCompact(36802), '36,8K');
    assert.equal(K.fmtCompact(2_500_000), '2,5M');
    assert.equal(K.fmtCompact(10_000_000), '10M');
    assert.equal(K.fmtPct(2.43), '2,4%');
    assert.equal(K.fmtPct(2), '2,0%');
    assert.equal(K.fmtPct(-1.25, { signed: true }), '−1,3%');
    assert.equal(K.fmtSigned(-0.0001), '0', 'a zero at display precision stays unsigned in a comma locale');
    assert.equal(K.fmtRatio(3.04), '3,0×');

    K.setFormatLocale('ar-EG');
    assert.match(K.fmtCount(36802), /^[0-9][0-9\D]*$/, 'Latin digits (JetBrains Mono numerals) in every region');
    assert.doesNotMatch(K.fmtCount(36802), /[٠-٩]/);

    K.setFormatLocale('en-GB');
    assert.equal(K.fmtCount(36802), '36,802');
  } finally { K.setFormatLocale('en-US'); }
  assert.equal(K.fmtCount(1234.5), '1,234.5', 'switching back restores en-US');
});

test('initFormatLocale: navigator.language first, then languages[0], else en-US', async () => {
  const K = await import(R('lib/passport-format.js'));
  const T = await import(R('core/relative-time.js'));
  try {
    assert.equal(T.initFormatLocale({ language: 'fr-FR', languages: ['de-DE'] }), 'fr-FR');
    assert.equal(T.initFormatLocale({ languages: ['de-DE'] }), 'de-DE');
    assert.equal(T.initFormatLocale({}), 'en-US');
    assert.equal(T.initFormatLocale(null), 'en-US');
  } finally { K.setFormatLocale('en-US'); }
});

test('boot: app.js sets the locale before the first render and starts the one ticker', () => {
  const app = read('app.js');
  const boot = app.indexOf('export async function initSocialApp() {');
  assert.ok(app.indexOf('initFormatLocale();', boot) > boot);
  assert.ok(app.indexOf('initFormatLocale();', boot) < app.indexOf('render();', boot), 'before the first render');
  assert.equal((app.match(/initRelativeTimeTicker\(\)/g) || []).length, 1, 'one ticker');
  // The kernel itself stays pure (no navigator read).
  assert.doesNotMatch(read('lib/passport-format.js').replace(/^\s*\/\/.*$/gm, ''), /\bnavigator\./);
});

// ── the one relative-time ladder ───────────────────────────────────────────

test('fmtRelative: Intl.RelativeTimeFormat words on the one ladder', async () => {
  const K = await import(R('lib/passport-format.js'));
  const w = (ms, o = {}) => K.fmtRelative(iso(ms), { now: NOW, ...o });
  assert.equal(w(30 * 1000), 'just now');
  assert.equal(w(119 * 1000), 'just now');
  assert.equal(w(2 * MIN), '2 minutes ago');
  assert.equal(w(59 * MIN), '59 minutes ago');
  assert.equal(w(60 * MIN), '1 hour ago');
  assert.equal(w(5 * HR), '5 hours ago');
  assert.equal(w(30 * HR), 'yesterday');
  assert.equal(w(3 * DAY), '3 days ago');
  assert.equal(w(61 * DAY), null, '60-day stop by default');
  assert.equal(w(400 * DAY, { maxDays: Infinity }), '400 days ago');
  assert.equal(w(-5 * MIN), 'just now', 'clock skew');
  assert.equal(w(-60 * MIN), null, 'a real future instant has no age');
  assert.equal(K.fmtRelative('2026-10-26', { now: NOW }), 'today');
  assert.equal(K.fmtRelative('2026-10-25', { now: NOW }), 'yesterday');
  assert.equal(K.fmtRelative(null, { now: NOW }), null);
  // Matches Intl exactly (no hand-rolled words).
  const rtf = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto', style: 'long' });
  assert.equal(w(7 * MIN), rtf.format(-7, 'minute'));
  assert.equal(w(3 * HR), rtf.format(-3, 'hour'));
  // fmtAge keeps the date pairing.
  assert.equal(K.fmtAge(iso(3 * HR), { now: NOW }), 'Oct 26 · 3 hours ago');
});

test('fmtRelative: the words stay English in a non-English region (the product copy is English)', async () => {
  const K = await import(R('lib/passport-format.js'));
  try {
    K.setFormatLocale('de-DE');
    assert.equal(K.fmtRelative(iso(3 * HR), { now: NOW }), '3 hours ago');
    K.setFormatLocale('en-GB');
    assert.equal(K.fmtRelative(iso(3 * HR), { now: NOW }), '3 hours ago');
  } finally { K.setFormatLocale('en-US'); }
});

test('duplicates: the hand-rolled "3 h ago" ladders now use the shared helper', async () => {
  const S = await import(R('adapters/status-adapter.js'));
  const C = await import(R('adapters/calendar-settings-adapter.js'));
  const E = await import(R('adapters/edition-sync-adapter.js'));
  const T = await import(R('screens/status/tools-adapter.js'));
  assert.equal(S.ago(iso(3 * HR), NOW), '3 hours ago');
  assert.equal(S.ago(iso(-HR), NOW), 'just now');
  assert.equal(S.ago(null, NOW), '—');
  assert.equal(C.readAgo(iso(12 * MIN), NOW), '12 minutes ago');
  assert.equal(C.readAgo('nope', NOW), null);
  assert.equal(E.fmtAgo(iso(2 * DAY), NOW), '2 days ago');
  assert.equal(E.fmtAgo(null, NOW), '');
  assert.equal(T.measuredAgo(iso(25 * MIN), NOW), 'Measured 25 minutes ago');
  assert.equal(T.measuredAgo(iso(5 * MIN), NOW), '');
  // No hand-rolled ladder survives in these files.
  for (const f of ['adapters/status-adapter.js', 'adapters/calendar-settings-adapter.js', 'adapters/edition-sync-adapter.js',
    'adapters/event-calendar-adapter.js', 'screens/status/tools-adapter.js']) {
    const src = read(f);
    assert.doesNotMatch(src, /`\$\{\w+\} (?:min|h|d) ago`/, f);
    assert.match(src, /fmtRelative/, f);
  }
});

// ── the shared ticker ──────────────────────────────────────────────────────

function fakeDoc() {
  const listeners = {};
  const els = [];
  const el = (attrs, text) => {
    const e = {
      attrs: { ...attrs },
      textContent: text,
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
    };
    els.push(e);
    return e;
  };
  return {
    els,
    el,
    visibilityState: 'visible',
    querySelectorAll(sel) { assert.equal(sel, '[data-relative-time]'); return els.filter((e) => e.getAttribute('data-relative-time') != null); },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeEventListener(ev, fn) { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); },
    listeners,
  };
}

test('liveTimeHtml: escaped <time> with the ISO, the kind and the absolute moment in title', async () => {
  const T = await import(R('core/relative-time.js'));
  const t = iso(3 * HR);
  const html = T.liveTimeHtml(t, { nowMs: NOW });
  assert.equal(html, `<time datetime="${t}" data-relative-time="${t}" data-rt="age" title="Oct 26, 10:00 AM CT">Oct 26 · 3 hours ago</time>`);
  assert.match(T.liveTimeHtml(t, { kind: 'words', nowMs: NOW }), /data-rt="words"[^>]*>3 hours ago<\/time>$/);
  assert.equal(T.liveTimeHtml('"><img src=x onerror=alert(1)>', { absent: '<b>—</b>' }), '&lt;b&gt;—&lt;/b&gt;');
  assert.equal(T.liveTimeHtml(null), '—');
});

test('ticker: one 60 s interval re-words every [data-relative-time]; hidden windows skip; showing catches up', async () => {
  const T = await import(R('core/relative-time.js'));
  const doc = fakeDoc();
  const t = iso(0);
  const a = doc.el({ 'data-relative-time': t, 'data-rt': 'words' }, 'just now');
  const b = doc.el({ 'data-relative-time': t }, 'Oct 26 · just now');
  doc.el({ class: 'unrelated' }, 'keep');
  let now = NOW;
  const intervals = [];
  const timers = { setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }, clearInterval: () => { intervals.length = 0; } };
  const stop = T.initRelativeTimeTicker({ doc, timers, now: () => now });
  try {
    assert.equal(intervals.length, 1);
    assert.equal(intervals[0].ms, 60_000);
    // A second init is the same ticker.
    T.initRelativeTimeTicker({ doc, timers, now: () => now });
    assert.equal(intervals.length, 1, 'a single shared ticker');

    now = NOW + 5 * MIN;
    intervals[0].fn();
    assert.equal(a.textContent, '5 minutes ago');
    assert.equal(b.textContent, 'Oct 26 · 5 minutes ago');
    assert.equal(a.getAttribute('title'), 'Oct 26, 1:00 PM CT', 'absolute date filled into title');
    assert.equal(doc.els[2].textContent, 'keep');

    doc.visibilityState = 'hidden';
    now = NOW + 2 * HR;
    intervals[0].fn();
    assert.equal(a.textContent, '5 minutes ago', 'no work while hidden');
    doc.visibilityState = 'visible';
    doc.listeners.visibilitychange.forEach((fn) => fn());
    assert.equal(a.textContent, '2 hours ago', 'catches up when shown');
  } finally { stop(); }
  assert.equal(intervals.length, 0, 'stop clears the interval');
});

test('ticker: the activity panel renders its ages as live times', async () => {
  const src = read('layout/activity-panel.js');
  assert.match(src, /import \{ liveTimeHtml \} from '\.\.\/core\/relative-time\.js'/);
  assert.match(src, /when \? liveTimeHtml\(when/);
  assert.match(src, /Refreshed \$\{generated\}/);
  const { renderActivityPanel } = await import(R('layout/activity-panel.js'));
  const at = new Date(Date.now() - 3 * HR).toISOString();
  const html = renderActivityPanel({
    runs: [{ id: 1, status: 'success', runType: 'manual', finishedAt: at, startedAt: at, durationMs: 1000, platform: 'instagram' }],
    inFlight: [], failedLast24h: 0, successLast24h: 1, generatedAt: at,
  });
  assert.match(html, new RegExp(`<time datetime="${at}" data-relative-time="${at}" data-rt="age"`));
  assert.match(html, /Refreshed <time [^>]*data-rt="words"[^>]*>3 hours ago<\/time>/);
});

// ── item 6: the event sheet's Central-day pin ──────────────────────────────

test('event sheet "today" is the Calendar\'s own Central day (intentional pin, kept)', async () => {
  const K = await import(R('lib/passport-format.js'));
  const sheet = read('overlays/event-sheet/handlers.js');
  const sheetIndex = read('overlays/event-sheet/index.js');
  const cal = read('adapters/event-calendar-adapter.js');
  const zoneOf = (src) => (src.match(/timeZone: '([^']+)', year: 'numeric', month: '2-digit', day: '2-digit'/) || [])[1];
  assert.equal(zoneOf(sheet), K.DAY_TZ);
  assert.equal(zoneOf(sheetIndex), K.DAY_TZ);
  assert.equal(zoneOf(cal), K.DAY_TZ, 'the Calendar grid files "today" on the same day basis');
  assert.equal(K.DAY_TZ, 'America/Chicago');
});

// ── fix round 1 · every remaining hand-rolled age is on the one ladder ─────

test('kernel: fmtDayOffset / fmtUnitOffset / fmtAgoWords speak the one Intl ladder', async () => {
  const K = await import(R('lib/passport-format.js'));
  assert.equal(K.fmtDayOffset(0), 'today');
  assert.equal(K.fmtDayOffset(-0), 'today');
  assert.equal(K.fmtDayOffset(-1), 'yesterday');
  assert.equal(K.fmtDayOffset(1), 'tomorrow');
  assert.equal(K.fmtDayOffset(-6), '6 days ago');
  assert.equal(K.fmtDayOffset(3), 'in 3 days');
  assert.equal(K.fmtDayOffset(1.5), null);
  assert.equal(K.fmtDayOffset('x'), null);
  assert.equal(K.fmtUnitOffset(-5, 'week'), '5 weeks ago');
  assert.equal(K.fmtUnitOffset(-4, 'month'), '4 months ago');
  assert.equal(K.fmtUnitOffset(-4, 'year'), null);
  assert.equal(K.fmtAgoWords(iso(5 * MIN), { now: NOW }), '5 minutes ago');
  assert.equal(K.fmtAgoWords(iso(3 * HR), { now: NOW }), '3 hours ago');
  assert.equal(K.fmtAgoWords(iso(20 * DAY), { now: NOW }), '20 days ago', 'no 60-day stop, no week rung');
  assert.equal(K.fmtAgoWords(iso(-MIN), { now: NOW }), 'just now');
  assert.equal(K.fmtAgoWords('nope', { now: NOW }), null);
});

test('streaming chips (both Macs): "5 minutes ago", never "5m ago"', async () => {
  const S = await import(R('adapters/streaming-freshness.js'));
  // freshnessFromTimestamp reads the wall clock and the ladder counts calendar
  // days, so "15 days ago" read 14 whenever the 15 days crossed a DST change
  // late in the evening. Pin the clock to NOW (no DST change in the 15 days).
  const realNow = Date.now;
  Date.now = () => NOW;
  try {
    const at = (ms) => new Date(Date.now() - ms).toISOString();
    assert.equal(S.freshnessFromTimestamp(at(5 * MIN + 5000)).ageLabel, '5 minutes ago');
    assert.equal(S.freshnessFromTimestamp(at(3 * HR + 5000)).ageLabel, '3 hours ago');
    assert.equal(S.freshnessFromTimestamp(at(2 * DAY + 5000)).ageLabel, '2 days ago');
    assert.equal(S.freshnessFromTimestamp(at(15 * DAY)).ageLabel, '15 days ago');
    assert.equal(S.freshnessFromTimestamp(new Date(Date.now() + HR).toISOString()).ageLabel, null, 'a future instant is not an age');
  } finally {
    Date.now = realNow;
  }
});

test('the day-count surfaces read the same ladder', async () => {
  const { relDay } = await import(R('components/figure-kit.js'));
  assert.equal(relDay('2026-10-20', '2026-10-26'), '6 days ago');
  assert.equal(relDay('2026-10-25', '2026-10-26'), 'yesterday');
  const { ageWordsShort } = await import(R('adapters/collection-adapter.js'));
  assert.equal(ageWordsShort(0), 'read today');
  assert.equal(ageWordsShort(6), 'read 6 days ago');
  assert.equal(ageWordsShort(77), 'read 11 weeks ago');
  const { agoPhrase } = await import(R('screens/connections/status-table.js'));
  assert.equal(agoPhrase(0), 'today');
  assert.equal(agoPhrase(1), 'yesterday');
  assert.equal(agoPhrase(9), '9 days ago');
  assert.equal(agoPhrase(null), null);
  const { countdown } = await import(R('adapters/event-sheet-adapter.js'));
  assert.deepEqual(countdown('2026-10-23', '2026-10-26'), { label: '3 days ago', tone: 'past' });
  assert.deepEqual(countdown('2026-10-28', '2026-10-26'), { label: 'in 2 days', tone: '' });
  assert.deepEqual(countdown('2026-10-27', '2026-10-26'), { label: 'tomorrow', tone: 'soon' });
  assert.deepEqual(countdown('2026-10-26', '2026-10-26'), { label: 'today', tone: 'soon' });
  assert.deepEqual(countdown('2026-10-25', '2026-10-26'), { label: 'yesterday', tone: 'past' });
  const { relDays } = await import(R('adapters/event-calendar-adapter.js'));
  assert.equal(relDays('2026-10-23', '2026-10-26'), '3 days ago');
  assert.equal(relDays('2026-10-30', '2026-10-26'), 'in 4 days');
  const { pitchAgeBand } = await import(R('adapters/followups-rule.js'));
  assert.equal(pitchAgeBand(0), 'Pitched today');
  assert.equal(pitchAgeBand(1), 'Pitched yesterday');
  assert.equal(pitchAgeBand(9), 'Pitched 9 days ago');
  assert.equal(pitchAgeBand(40), 'Pitched 5 weeks ago');
  assert.equal(pitchAgeBand(130), 'Pitched 4 months ago');
  const { dayLabel } = await import(R('screens/music/pitch-roi.js'));
  assert.equal(dayLabel('2026-09-20', '—', new Date(2026, 8, 24, 15)), '4 days ago');
});

test('format gate: the ladders the critic named are gone (only a policy sentence remains)', () => {
  const AGE = /\$\{[^}]+\}\s?[dhmw] ago|['"`]\s?[dhmw] ago|\$\{[^}]+\}\s?(?:min|mins|hr|hrs|hours?|days?|weeks?|months?)\s+ago|['"`]\s?(?:min|mins|hr|hrs|hours?|days?|weeks?|months?) ago/;
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  for (const f of [
    'adapters/streaming-freshness.js', 'screens/music/pitch-roi.js', 'components/figure-kit.js',
    'adapters/collection-adapter.js', 'screens/connections/status-table.js', 'adapters/event-sheet-adapter.js',
    'adapters/followups-rule.js', 'screens/music/pitching/followups-model.js', 'adapters/connections-runs-adapter.js',
    'adapters/event-calendar-adapter.js', 'screens/connections/dispositions.js', 'screens/connections/node-panel.js',
  ]) {
    assert.doesNotMatch(strip(read(f)), AGE, f);
  }
});
