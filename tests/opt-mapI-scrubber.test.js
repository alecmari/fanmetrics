'use strict';
// opt-mapI-scrubber.test.js — 2026-09-24 optimize-16, unit "Map I".
// The audience map's time scrubber: stops are real capture dates, one window
// per scope per platform, not-captured is never 0, one shared colour scale,
// keyboard + aria, the one-capture note, and no inline handlers.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.join(ROOT, ...p));
const geoMap = () => esm('renderer', 'social', 'components', 'geo-map.js');
const adapter = () => esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');

const ent = (name, code, listeners, region = null) => ({ code, name, region, listeners, activeListeners: null, activePct: null });

// A Spotify-like platform: three windows, newest first (the read model's order).
function spotifyPlatform() {
  return {
    platformKey: 'spotify',
    capturedAt: '2026-09-20',
    scopes: [
      { scope: 'country', period: 'last_28_days', entries: [ent('United States', 'US', 900), ent('Germany', 'DE', 300)] },
      { scope: 'city', period: 'last_28_days', entries: [ent('Berlin', 'DE', 120)] },
    ],
    windows: [
      { capturedAt: '2026-09-20', scopes: [
        { scope: 'country', period: 'last_28_days', entries: [ent('United States', 'US', 900), ent('Germany', 'DE', 300)] },
        { scope: 'city', period: 'last_28_days', entries: [ent('Berlin', 'DE', 120)] },
      ] },
      // Cities only on this date, plus a country row under ANOTHER window,
      // which must not leak into the series.
      { capturedAt: '2026-09-06', scopes: [
        { scope: 'country', period: 'last_7_days', entries: [ent('France', 'FR', 50)] },
        { scope: 'city', period: 'last_28_days', entries: [ent('Berlin', 'DE', 100)] },
      ] },
      { capturedAt: '2026-08-30', scopes: [
        { scope: 'country', period: 'last_28_days', entries: [ent('United States', 'US', 700), ent('Norway', 'NO', null)] },
      ] },
      // Only another window on this date: not a stop at all.
      { capturedAt: '2026-08-01', scopes: [
        { scope: 'country', period: 'last_7_days', entries: [ent('Spain', 'ES', 5)] },
      ] },
    ],
  };
}

test('Map I · buildGeoTimeline: real capture dates, oldest first, one window per scope', async () => {
  const { buildGeoTimeline } = await adapter();
  const tl = buildGeoTimeline(spotifyPlatform());
  assert.deepEqual(tl.stops.map((s) => s.capturedAt), ['2026-08-30', '2026-09-06', '2026-09-20']);
  assert.equal(tl.countryPeriod, 'last_28_days');
  assert.equal(tl.hasCountry, true);
  assert.equal(tl.hasCity, true);
  // The 7-day France row never enters the 28-day series.
  const names = tl.stops.flatMap((s) => (s.countries || []).map((r) => r.name));
  assert.ok(!names.includes('France') && !names.includes('Spain'), 'no other-window rows');
  // Not captured is null, never an empty list or a zero.
  assert.equal(tl.stops[0].cities, null);
  assert.equal(tl.stops[1].countries, null);
  // A NULL listeners cell is dropped, never read as 0.
  assert.ok(!tl.stops[0].countries.some((r) => r.name === 'Norway'), 'null listeners is not a zero row');
  assert.equal(tl.stops[2].lead, '28 days ending');
  assert.equal(tl.stops[2].date, 'Sep 20 2026');
});

test('Map I · window words are read from the stored token, never guessed', async () => {
  const { geoWindowWords, geoWindowLead, geoStopDate } = await adapter();
  assert.equal(geoWindowWords('l28'), '28 days');
  assert.equal(geoWindowWords('last_7_days'), '7 days');
  assert.equal(geoWindowWords('l365'), '365 days');
  assert.equal(geoWindowWords('lifetime'), 'all time');
  assert.equal(geoWindowWords('ytd'), 'year to date');
  assert.equal(geoWindowWords('weird'), null);
  assert.equal(geoWindowLead('weird', null, { country: true, city: false }), 'captured');
  assert.equal(geoWindowLead('lifetime', null, { country: true, city: false }), 'all time as of');
  assert.equal(geoStopDate('2026-06-08T00:00:00Z'), 'Jun 8 2026');
});

test('Map I · a platform with one capture gets the one-line note, not a scrubber', async () => {
  const m = await geoMap();
  const pts = [{ kind: 'country', iso: 'US', name: 'United States', value: 5, lat: 39, lon: -98 }];
  const html = m.worldMapHTML(pts, { id: 'mapi-one', timeline: { key: 'k', stops: [{ capturedAt: '2026-09-20', points: pts }] } });
  assert.match(html, /Only one capture so far — the map will animate once there are two\./);
  assert.ok(!/class="wscrub"/.test(html));
  const none = m.worldMapHTML(pts, { id: 'mapi-none', timeline: { key: 'k', stops: [] } });
  assert.ok(!/wscrub/.test(none), 'no stops, no note and no scrubber');
});

function threeStops() {
  const us = (v) => ({ kind: 'country', iso: 'US', name: 'United States', value: v, lat: 39, lon: -98 });
  const de = (v) => ({ kind: 'country', iso: 'DE', name: 'Germany', value: v, lat: 51, lon: 10 });
  return [
    { capturedAt: '2026-06-01', date: 'Jun 1 2026', lead: '28 days ending', points: [us(10), de(900)] },
    { capturedAt: '2026-06-03', date: 'Jun 3 2026', lead: '28 days ending', missing: 'cities not captured on this date', points: [us(900)] },
    { capturedAt: '2026-07-01', date: 'Jul 1 2026', lead: '28 days ending', points: [us(900), de(10)] },
  ];
}

test('Map I · the scrubber: glass track, real-time tick spacing, aria, latest drawn first', async () => {
  const m = await geoMap();
  const html = m.worldMapHTML(threeStops()[2].points, {
    id: 'mapi-a', timeline: { key: 'spotify|l28', platformLabel: 'Spot<i>fy', stops: threeStops() },
  });
  // 2026-09-25 optimize-16 w2a1: the scrubber is content, so it is not glass
  // (DESIGN-1.6 §2.1); the knob and the track's ends carry capture dates (§5.5).
  assert.match(html, /class="wscrub-cap"><div class="wscrub-in">/);
  assert.ok(!/data-glass|class="[^"]*\blg\b/.test(html.slice(html.indexOf('class="wscrub"'))), 'no glass on the scrubber');
  assert.match(html, /<span class="wscrub-knob">Jul 1 2026<\/span>/, 'the knob is labelled with its capture date');
  assert.match(html, /<div class="wscrub-ends" aria-hidden="true"><span>Jun 1 2026<\/span><span>Jul 1 2026<\/span><\/div>/);
  assert.match(html, /role="slider"/);
  assert.match(html, /aria-valuemax="2" aria-valuenow="2"/);
  assert.match(html, /aria-valuetext="28 days ending Jul 1 2026, Spot&lt;i&gt;fy, capture 3 of 3"/);
  assert.ok(!html.includes('Spot<i>fy'), 'the platform label is escaped');
  assert.match(html, /data-stop="2"/, 'the latest stop is drawn first');
  // Ticks: Jun 1 → 0, Jun 3 → 2/30, Jul 1 → 1 (real days, not even spacing).
  const xs = [...html.matchAll(/class="wscrub-tick[^"]*" style="--x:([\d.]+)"/g)].map((x) => Number(x[1]));
  assert.deepEqual(xs.map((x) => x.toFixed(3)), ['0.000', (2 / 30).toFixed(3), '1.000']);
  assert.match(html, /<time class="wscrub-date" datetime="2026-07-01">Jul 1 2026<\/time>/);
  assert.ok(!/\son[a-z]+=/i.test(html), 'no inline handlers');
  assert.match(html, /data-action="wscrub-play"/);
});

test('Map I · one colour scale across every stop: the same value paints the same', async () => {
  const m = await geoMap();
  const stops = threeStops();
  const paintOf = (html, iso) => (new RegExp(`class="land geo-c on-data"[^>]*style="fill:([^"]+)"[^>]*data-iso="${iso}"`).exec(html) || [])[1];
  const a = m.worldMapHTML(stops[2].points, { id: 'mapi-b', timeline: { key: 'k', stops } });
  // Germany = 10 on the latest stop and US = 10 on the first: same number, same paint.
  const frame0 = m.worldMapHTML(stops[0].points, { id: 'mapi-b-f', scaleValues: [10, 900, 900, 900, 10], _frame: true });
  assert.ok(paintOf(a, 'DE'));
  assert.equal(paintOf(a, 'DE'), paintOf(frame0, 'US'));
  assert.match(a, /one key for every capture date/);
});

// Minimal DOM: only what the scrubber wiring reaches.
function fakeEl(attrs = {}, tag = 'div') {
  const el = {
    tag, attrs: { ...attrs }, dataset: {}, style: { setProperty(k, v) { this[k] = v; } },
    listeners: {}, children: [], hidden: false, textContent: '',
    classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); },
      toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); }, contains(c) { return this.set.has(c); } },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
      walk(this); return out;
    },
    matches(sel) {
      const mm = /^\.([\w-]+)$/.exec(sel);
      if (mm) return this.classList.contains(mm[1]);
      const ma = /^\[([\w-]+)\]$/.exec(sel);
      if (ma) return this.getAttribute(ma[1]) != null;
      return sel === this.tag;
    },
    closest(sel) { let n = this; while (n) { if (n.matches && n.matches(sel)) return n; n = n.parent; } return null; },
    append(...cs) { for (const c of cs) { c.parent = this; this.children.push(c); } return this; },
  };
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') for (const c of String(v).split(/\s+/)) el.classList.add(c);
    if (k.startsWith('data-')) el.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
  }
  return el;
}

test('Map I · keyboard steps between stops; Home/End jump; play toggles and never bubbles', async () => {
  const m = await geoMap();
  const id = 'mapi-k';
  // Register the series exactly as a render would.
  m.worldMapHTML(threeStops()[2].points, { id, timeline: { key: 'k', platformLabel: 'Spotify', stops: threeStops() } });
  const svg = fakeEl({ viewBox: '0 0 1000 480', 'data-stop': '2' }, 'svg');
  const ro = fakeEl({ class: 'wreadout' }).append(fakeEl({ class: 'rv' }), fakeEl({ class: 'rn' }), fakeEl({ class: 'rs' }));
  const wmap = fakeEl({ class: 'wmap' }).append(svg, ro);
  const track = fakeEl({ class: 'wscrub-track' });
  const play = fakeEl({ class: 'wscrub-play' });
  const miss = fakeEl({ class: 'wscrub-miss' });
  const past = fakeEl({ class: 'wscrub-past' });
  const scrub = fakeEl({ class: 'wscrub', 'data-wscrub': id, 'data-i': '2', 'data-n': '3' })
    .append(play, track, fakeEl({ class: 'wscrub-date' }), miss, past);
  const host = fakeEl().append(wmap, scrub);
  assert.ok(m.wireWorldMap(host));
  const key = (k) => {
    let stopped = false;
    for (const fn of scrub.listeners.keydown) fn({ key: k, target: track, preventDefault() {}, stopPropagation() { stopped = true; } });
    return stopped;
  };
  assert.ok(key('ArrowLeft'), 'a handled key never reaches the app');
  assert.equal(scrub.dataset.i, '1');
  assert.equal(track.getAttribute('aria-valuenow'), '1');
  assert.equal(track.getAttribute('aria-valuetext'), '28 days ending Jun 3 2026, Spotify, capture 2 of 3, cities not captured on this date');
  assert.equal(miss.textContent, ' · cities not captured on this date');
  assert.equal(past.hidden, false, 'off the latest stop, the lists note shows');
  key('Home');
  assert.equal(scrub.dataset.i, '0');
  key('ArrowLeft');
  assert.equal(scrub.dataset.i, '0', 'clamped at the first capture');
  key('End');
  assert.equal(scrub.dataset.i, '2');
  assert.equal(past.hidden, true);
  let bubbled = true;
  for (const fn of scrub.listeners.click) fn({ target: play, stopPropagation() { bubbled = false; } });
  assert.equal(bubbled, false);
  assert.equal(play.getAttribute('aria-pressed'), 'true');
  assert.equal(scrub.dataset.i, '0', 'play from the end starts at the first capture');
  for (const fn of scrub.listeners.click) fn({ target: play, stopPropagation() {} });
  assert.equal(play.getAttribute('aria-pressed'), 'false');
});

test('Map I · Audience wires the series in Latest mode only, and asks for enough windows', () => {
  // 2026-09-25 optimize-16 w2a1: Where lives in screens/explore/audience/
  // where.js (no Movement mode — the Compare-to column replaces it) and its
  // lists follow the scrubber (`listsFollow`).
  const view = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/explore/audience/where.js'), 'utf8');
  assert.match(view, /timeline: tl,/);
  assert.match(view, /listsFollow: true,/);
  const ad = fs.readFileSync(path.join(ROOT, 'renderer/social/adapters/explore-audience-adapter.js'), 'utf8');
  assert.match(ad, /includeWindows: true, windowLimit: 52/);
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/11-geo-map.css'), 'utf8');
  const block = css.slice(css.indexOf('THE TIME SCRUBBER'));
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(block), 'tokens only, no hex');
  assert.ok(!/transition:[^;]*\b(width|height|left|top)\b/.test(block), 'motion is transform/opacity only');
});
