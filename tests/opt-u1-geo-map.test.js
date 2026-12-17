'use strict';

// tests/opt-u1-geo-map.test.js — optimize-16 unit U1 (GEO & MAP), 2026-09-24.
//
// Pins the behaviour this unit changed:
//   42/48  cities resolve through the real GeoNames gazetteer (state- and
//          country-scoped), lazily, with the map redrawing itself when it lands;
//          one city dataset for every caller.
//   43     every US ZIP3 prefix the table knows places, short codes zero-padded.
//   44     full ISO 3166-1 identity on BOTH twins, spelling variants collapse.
//   45     the map places Bahrain, Malta, Hong Kong, Andorra, Curaçao …
//   46     log-scaled ramp, real unit word (never "VALUE"), diverging movement
//          ramp, view presets + data fit, legible dots.
//   50     Explore's song geography follows the platform that has the window.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.join(ROOT, ...p));
const geoMap = () => esm('renderer', 'social', 'components', 'geo-map.js');
const mainIdentity = require(path.join(ROOT, 'electron', 'shared', 'country-identity.js'));

// ── 42 · the lazy gazetteer: pending first, resolved after ──────────────────
// MUST run first in this file: it observes the module before the index loads.

test('42 · a city the hand table does not know is PENDING until the gazetteer lands, then places', async () => {
  const m = await geoMap();
  if (!m.cityIndexReady()) {
    const [pt] = m.geoPointsFromRows({ top_cities: [{ name: 'Chattanooga', code: 'USA', region: 'Tennessee', value: 9 }] }, {});
    assert.equal(pt.lat, null, 'no coordinate is guessed while the index loads');
    assert.ok(pt._pending, 'the point is marked pending so the map can redraw itself');
  }
  const idx = await m.whenCityIndexReady();
  assert.ok(idx, 'the gazetteer index loads');
  assert.ok(m.cityIndexReady());
  const [pt] = m.geoPointsFromRows({ top_cities: [{ name: 'Chattanooga', code: 'USA', region: 'Tennessee', value: 9 }] }, {});
  assert.ok(pt.lat != null && Math.abs(pt.lat - 35.05) < 0.2, 'resolves synchronously once loaded');
  assert.equal(pt._pending, undefined);
});

test('42 · a US state on the row picks the right same-named city, or refuses', async () => {
  const m = await geoMap();
  await m.whenCityIndexReady();
  const near = (ll, lat, lon) => ll && Math.abs(ll[0] - lat) < 0.3 && Math.abs(ll[1] - lon) < 0.3;
  assert.ok(near(m.cityLatLon({ name: 'Lawrence', code: 'USA', region: 'Kansas' }), 38.97, -95.24), 'Lawrence KS, not MA');
  assert.ok(near(m.cityLatLon({ name: 'Anderson', code: 'USA', region: 'South Carolina' }), 34.5, -82.65), 'Anderson SC, not IN');
  assert.ok(near(m.cityLatLon({ name: 'Portland', code: '', region: 'ME' }), 43.66, -70.26), 'Portland ME from a code-less Spotify row');
  assert.ok(near(m.cityLatLon({ name: 'Kansas City', code: 'US', region: 'KS' }), 39.115, -94.627), 'the context-qualified override still wins');
  assert.ok(near(m.cityLatLon({ name: 'London', code: 'CAN', region: 'Ontario' }), 42.98, -81.23), 'London ON under a Canadian capture');
  assert.ok(near(m.cityLatLon({ name: 'Indpls', code: 'US', region: 'IN' }), 39.77, -86.16), "Spotify's own abbreviation");
  // Honest refusals: a state that holds no candidate, and a cross-country tie.
  assert.equal(m.cityLatLon({ name: 'Miami', code: 'USA', region: 'Oklahoma' }), null,
    'Miami OK is under the gazetteer floor — never relocated to Miami FL');
  assert.equal(m.cityLatLon({ name: 'Dublin', code: '', region: 'L' }), null,
    'no country and several Dublins — not guessed');
});

test('48 · the geo family loader resolves cities through the SAME resolver as the map (no world-cities.js)', () => {
  const fs = require('fs');
  const runtime = [
    'renderer/social/screens/explore/families/geo.js',
    'renderer/social/components/geo-map-interactions.js',
    'renderer/social/components/geo-map.js',
    'renderer/social/adapters/release-geo-adapter.js',
  ];
  for (const f of runtime) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\/.*$/gm, '');
    assert.ok(!/world-cities\.js['"]/.test(src), `${f} no longer imports data/world-cities.js`);
  }
  const geo = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/explore/families/geo.js'), 'utf8');
  assert.match(geo, /cityLatLon\(\{ name: e\.name, code: e\.code, region: e\.region \}\)/);
});

// ── 43 · ZIP3 ────────────────────────────────────────────────────────────────

test('43 · ZIP3: short codes are zero-padded and place at their principal city, approx-flagged', async () => {
  const m = await geoMap();
  const z = await esm('renderer', 'social', 'data', 'us-zip3.js');
  const metros = await esm('renderer', 'social', 'data', 'pandora-zip3-metros.js');
  assert.ok(Object.keys(z.US_ZIP3).length >= 850, 'a complete table, not eight rows');
  assert.equal(z.zip3Key('ZIP3-20'), '020');
  assert.equal(z.zip3Key('7'), '007');
  assert.equal(z.zip3Key('abc'), null);
  assert.equal(metros.zip3ToMetro('ZIP3-20').zip3, 'ZIP3-020');
  for (const [lat, lon] of Object.values(z.US_ZIP3)) {
    assert.ok(Number.isFinite(lat) && Number.isFinite(lon), 'finite coordinates');
    assert.ok(lat > 18 && lat < 72 && lon > -180 && lon < -65, `inside the US (${lat},${lon})`);
    assert.ok(m.ll2xy(lat, lon), 'and on the map');
  }
  const pts = m.geoPointsFromRows({ top_countries: [
    { name: 'ZIP3-20', code: 'ZIP3-20', value: 3 },
    { name: 'ZIP3-001', code: 'ZIP3-001', value: 1 },
  ] }, { isZip: true, unitWord: 'listeners', countryPeriod: 'lifetime' });
  assert.equal(pts[0].name, 'ZIP3 20', 'the NAME keeps the raw prefix — the ranked list keys on it');
  assert.ok(pts[0].approx && pts[0].lat != null, 'placed, and flagged approximate');
  assert.match(pts[0].sub, /Norwood, MA area · approx · listeners · lifetime/);
  assert.equal(pts[1].lat, null, 'an unknown prefix is not on the map — never a neighbour');
  assert.match(m.worldMapHTML(pts, { id: 'zz' }), /1 not on map · ZIP3 001/);
});

// ── 44 · country identity, both twins ────────────────────────────────────────

test('44 · full ISO identity on both twins, and spelling variants collapse', async () => {
  const r = await esm('renderer', 'social', 'adapters', 'country-codes.js');
  const cases = [
    [{ code: 'AIA', name: 'Anguilla' }, 'AI'], [{ code: 'ATG', name: 'Antigua & Barbuda' }, 'AG'],
    [{ name: 'Antigua and Barbuda' }, 'AG'], [{ code: 'KNA', name: 'St. Kitts & Nevis' }, 'KN'],
    [{ name: 'Saint Kitts and Nevis' }, 'KN'], [{ name: 'St. Lucia' }, 'LC'], [{ name: 'Saint Lucia' }, 'LC'],
    [{ name: 'Turks & Caicos Islands' }, 'TC'], [{ name: 'Turks and Caicos' }, 'TC'],
    [{ name: 'St. Vincent & Grenadines' }, 'VC'], [{ name: 'St. Vincent and The Grenadines' }, 'VC'],
    [{ name: 'Virgin Islands, British' }, 'VG'], [{ code: 'VGB' }, 'VG'], [{ code: 'XKX', name: 'Kosovo' }, 'XK'],
    [{ code: 'MDV' }, 'MV'], [{ code: 'MUS' }, 'MU'], [{ code: 'CYM' }, 'KY'], [{ code: 'BMU' }, 'BM'],
    [{ code: 'CW' }, 'CW'], [{ code: 'LI' }, 'LI'], [{ code: 'MG' }, 'MG'], [{ name: 'Türkiye' }, 'TR'],
    [{ name: 'China mainland' }, 'CN'], [{ name: 'Hong Kong SAR China' }, 'HK'],
    [{ name: 'Moldova, Republic Of' }, 'MD'], [{ name: 'Tanzania, United Republic Of' }, 'TZ'],
  ];
  for (const [entry, want] of cases) {
    assert.equal(mainIdentity.iso2Of(entry), want, `main: ${JSON.stringify(entry)}`);
    assert.equal(r.iso2Of(entry), want, `renderer: ${JSON.stringify(entry)}`);
  }
  // Two spellings merge into ONE canonical row with one share.
  const merged = r.canonicalizeCountries([
    { code: 'ATG', name: 'Antigua & Barbuda', listeners: 3 },
    { code: 'ATG', name: 'Antigua and Barbuda', listeners: 2 },
    { code: 'US', name: 'US', listeners: 5 },
  ]);
  assert.deepEqual(merged.map((c) => [c.code, c.name, c.listeners]),
    [['AG', 'Antigua and Barbuda', 5], ['US', 'United States', 5]]);
  assert.equal(r.iso2Of({ code: 'ZZZ', name: 'Elbonia' }), null, 'still never guessed');
});

// ── 45 · the map places the small countries ─────────────────────────────────

test('45 · isoOf / countryLL cover the whole atlas, so small countries place', async () => {
  const m = await geoMap();
  for (const [name, code, iso] of [['Bahrain', 'BHR', 'BH'], ['Malta', 'MLT', 'MT'], ['Hong Kong', 'HKG', 'HK'],
    ['Andorra', 'AD', 'AD'], ['Curaçao', 'CW', 'CW'], ['Liechtenstein', 'LI', 'LI'], ['Mauritius', 'MUS', 'MU'],
    ['Cyprus', 'CYP', 'CY']]) {
    assert.equal(m.isoOf(name, code), iso, `${name} resolves`);
    const ll = m.countryLL(iso);
    assert.ok(ll && m.ll2xy(ll[0], ll[1]), `${name} has a centroid on the map`);
  }
  const pts = m.geoPointsFromRows({ top_countries: [{ name: 'Bahrain', code: 'BHR', value: 2 }, { name: 'Malta', code: 'MLT', value: 1 }] }, {});
  assert.equal(m.worldMapStats(pts, {}).unplaced, 0, 'both reach the map as dots');
});

// ── 46 · encoding and interaction ───────────────────────────────────────────

test('46 · log ramp: the United States reads distinctly from small countries', async () => {
  const m = await geoMap();
  const pts = m.geoPointsFromRows({ top_countries: [
    { name: 'United States', code: 'USA', value: 3563 }, { name: 'Ireland', code: 'IRL', value: 139 },
    { name: 'Germany', code: 'DEU', value: 140 }, { name: 'Poland', code: 'POL', value: 3 },
  ] }, { unitWord: 'listeners' });
  const html = m.worldMapHTML(pts, { id: 'lr', color: 'var(--chart-1)' });
  const fill = (iso) => new RegExp(`style="fill:([^"]*)"[^>]*data-iso="${iso}"`).exec(html)[1];
  assert.equal(fill('US'), 'var(--chart-1)', 'the largest value is the full accent');
  assert.notEqual(fill('IE'), fill('US'), 'Ireland is NOT in the top colour any more');
  assert.notEqual(fill('PL'), fill('IE'));
  assert.match(html, /log scale/);
  assert.match(html, />3,563</, 'the key ends on the real largest value');
  assert.match(html, />3</, 'and starts on the real smallest');
  const s = m.logScale([3, 3563]);
  assert.equal(s.t(3), 0); assert.equal(s.t(3563), 1);
  assert.ok(Math.abs(s.t(Math.sqrt(3 * 3563)) - 0.5) < 1e-9, 'geometric midpoint is the middle');
  assert.equal(m.logScale([]), null);
});

test('46 · the readout carries the caller’s unit word, never a literal "VALUE"', async () => {
  const m = await geoMap();
  const [noUnit] = m.geoPointsFromRows({ top_countries: [{ name: 'France', code: 'FR', value: 5 }] }, { countryPeriod: 'LAST_28_DAYS' });
  assert.equal(noUnit.sub, 'LAST 28 DAYS', 'no unit supplied → no unit printed');
  assert.ok(!/value/i.test(noUnit.sub));
  const [withUnit] = m.geoPointsFromRows({ top_countries: [{ name: 'France', code: 'FR', value: 5 }] }, { unitWord: 'plays', countryPeriod: 'ltd' });
  assert.equal(withUnit.sub, 'plays · ltd');
});

test('46 · movement mode: a signed delta switches to the gain / loss ramp', async () => {
  const m = await geoMap();
  const pts = m.geoPointsFromRows({ top_countries: [
    { name: 'United States', code: 'US', value: 40, delta: -40 },
    { name: 'Germany', code: 'DE', value: 4, delta: 4 },
  ] }, { unitWord: 'change' });
  assert.equal(pts[0].delta, -40, 'the sign is carried through');
  const html = m.worldMapHTML(pts, { id: 'mv' });
  assert.match(html, /style="fill:var\(--bad\)"[^>]*data-iso="US"/, 'the larger loss is the full loss hue');
  assert.match(html, /style="fill:color-mix\(in oklab, var\(--good\) \d+%, var\(--geo-paper\)\)"[^>]*data-iso="DE"/);
  assert.match(html, /gain · red loss/);
  // Unsigned rows keep the single-hue ramp.
  assert.ok(!/var\(--good\)/.test(m.worldMapHTML([{ kind: 'country', iso: 'US', name: 'US', value: 4 }], { id: 'x1' })));
});

test('46 · the map opens fitted to its data and offers World · N. America · Europe', async () => {
  const m = await geoMap();
  const us = m.worldMapHTML([{ kind: 'city', name: 'Houston', value: 3, lat: 29.76, lon: -95.37, iso: 'US' }], { id: 'fit' });
  const vb = /<svg viewBox="([^"]+)"/.exec(us)[1].split(' ').map(Number);
  assert.ok(vb[2] < 400, 'a single US place does not open on the whole world');
  assert.ok(vb.every(Number.isFinite));
  for (const v of ['fit', 'world', 'na', 'eu']) {
    assert.match(us, new RegExp(`data-action="wmap-view" data-view="${v}"`), `${v} preset is offered`);
  }
  assert.match(us, /data-view="fit" aria-pressed="true"/);
  // Dot radii are divided by the zoom so a dot keeps its size on screen.
  const r = Number(/class="core"[^>]*r="([\d.]+)" data-r="([\d.]+)"/.exec(us)[1]);
  assert.ok(r < m.DOT_R, 'the drawn radius is scaled to the zoom');
  // World-spread data opens on the world and does not offer a redundant "Fit".
  const world = m.worldMapHTML([
    { kind: 'country', iso: 'US', name: 'US', value: 3 }, { kind: 'country', iso: 'AU', name: 'AU', value: 3 },
    { kind: 'country', iso: 'JP', name: 'JP', value: 3 }, { kind: 'country', iso: 'BR', name: 'BR', value: 3 },
    { kind: 'country', iso: 'RU', name: 'RU', value: 3 },
  ], { id: 'wd' });
  assert.ok(!/data-view="fit"/.test(world));
  assert.match(world, /data-view="world" aria-pressed="true"/);
  assert.ok(!/<path class="conn"/.test(world), 'the dashed leader path is gone');
});

test('46 · a view preset click is handled inside the component and moves only the camera', async () => {
  const m = await geoMap();
  // Minimal DOM double: only what wireWorldMap touches.
  const mkEl = (attrs = {}) => {
    const el = {
      attrs: { ...attrs }, dataset: {}, style: {}, listeners: {}, children: [],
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
        let mm = /^\.([\w-]+)$/.exec(sel); if (mm) return this.classList.contains(mm[1]) || (this.attrs.class || '').split(' ').includes(mm[1]);
        mm = /^\[([\w-]+)\]$/.exec(sel); if (mm) return this.getAttribute(mm[1]) != null;
        mm = /^\[([\w-]+)="([^"]*)"\]$/.exec(sel); if (mm) return this.getAttribute(mm[1]) === mm[2];
        return sel === this.tag;
      },
      closest(sel) { let n = this; while (n) { if (n.matches && n.matches(sel)) return n; n = n.parent; } return null; },
      append(...cs) { for (const c of cs) { c.parent = this; this.children.push(c); } return this; },
    };
    return el;
  };
  const svg = mkEl({ viewBox: '100 50 190 83', 'data-vb-fit': '100 50 190 83', 'data-accent': 'var(--chart-1)' });
  svg.tag = 'svg';
  const dot = mkEl({ 'data-r': '6', class: 'core' });
  svg.append(dot);
  const btn = mkEl({ 'data-action': 'wmap-view', 'data-view': 'world' });
  btn.dataset.view = 'world';
  const ro = mkEl({ class: 'wreadout' });
  ro.append(mkEl({ class: 'rv' }), mkEl({ class: 'rn' }), mkEl({ class: 'rs' }));
  const wmap = mkEl({ class: 'wmap' });
  wmap.append(svg, btn, ro);
  const host = mkEl();
  host.append(wmap);
  assert.ok(m.wireWorldMap(host));
  let stopped = false;
  for (const fn of host.listeners.click) fn({ target: btn, stopPropagation() { stopped = true; } });
  assert.ok(stopped, 'the click never reaches the app dispatcher');
  assert.equal(svg.getAttribute('viewBox').split(' ').map(Number)[2], 1000, 'the world view is applied');
  assert.equal(btn.getAttribute('aria-pressed'), 'true');
  assert.equal(Number(dot.getAttribute('r')), 6, 'the dot is back at its world radius');
});

// ── 50 · the song-geography family follows the data ─────────────────────────

test('50 · Explore geo reads the Apple Music window when a song has one, in plays', async () => {
  const fam = await esm('renderer', 'social', 'screens', 'explore', 'families.js');
  assert.equal(fam.FAMILY_PLATFORMS.geo[0], 'applemusic', 'Apple first in the scope row');
  const { geoVM, geoUnitWord } = await esm('renderer', 'social', 'screens', 'explore', 'families', 'geo.js');
  assert.equal(geoUnitWord('applemusic'), 'plays');
  // 2026-09-24 optimize-16 (U22): Spotify per-song geography stores STREAMS.
  assert.equal(geoUnitWord('spotify'), 'streams');
  const entry = (name, code, v) => ({ code, name, region: null, listeners: v, lat: null, lon: null });
  const raw = { unread: false, available: true, songs: [{ id: 'r1', title: 'Song', plays: null, platforms: [
    { platformKey: 'spotify', capturedAt: '2026-09-01', source: 'extension',
      scopes: [{ scope: 'country', period: 'l28', entries: [entry('United States', 'US', 5)] }] },
    { platformKey: 'applemusic', capturedAt: '2026-09-19', source: 'extension',
      scopes: [{ scope: 'country', period: 'ltd', entries: [entry('United States', 'USA', 90), entry('Canada', 'CAN', 4)] }] },
  ] }] };
  const g = geoVM(raw, { geo: { song: 'r1' } });
  assert.equal(g.platformKey, 'applemusic');
  assert.equal(g.unitWord, 'plays');
  assert.equal(g.total, 94);
});
