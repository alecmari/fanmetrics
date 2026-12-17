'use strict';

// tests/s9-liveqa-m1-geo-and-pin.test.js
//
// S9 BUILD CAMPAIGN · MILESTONE-1 live-QA fixes, non-explore trees. Four of the
// seven reported defects have a testable contract; this file pins each one so a
// later edit cannot quietly re-open it.
//
//   D1  MAP ↔ LIST WAS ONE-WAY. `wireWorldMap` wrote `.on` onto
//       `[data-geo-row]` and never listened on those rows, so the instrument's
//       own "MAP ↔ LIST = ONE" ruling held in one direction and was a claim in
//       the other. Asserted through a DOM shim, BOTH ways, plus the "not on
//       map" row (a row that reaches no mark clears the read-out rather than
//       leaving the previous place lit under a different name).
//
//   D2  EXPLORE › AUDIENCE HAD NO LINK AT ALL. Its ranked rows carried no
//       `data-geo-row` and its panels carried no instrument marker. Asserted as
//       KEY PARITY — the key the ranked row emits is byte-identical to the
//       `data-geo-key` the map derives for the same row — because a link whose
//       two halves compute their keys separately is a link that silently rots.
//
//   D3  THE HONESTY CLAUSE WAS CUT MID-WORD. Music › release detail's
//       Geography as-of note ends in "one capture — movement unlocks with the
//       next", and `.sg-sec-note` is `white-space: nowrap`, so at the centre
//       pane's width the clause ran off the pane. Asserted: the note wraps, the
//       clause is present WHOLE, and it is rendered exactly once.
//
//   D6  ONE BOARD, TWO MEANINGS OF "AS OF". Today's explore-pin stamped the
//       ANSWER's capture date while every sibling card stamps the board's
//       shared dataset date — and which one a card carried depended on data the
//       reader cannot see. Asserted: the stamp is the shared dataset date
//       unconditionally, and the capture date is named, as a capture date, in
//       the ⓘ.
//
//       M2 AMENDMENT (S9 live-QA milestone 2, defect 11). M1 called that
//       shared stamp "the read date" and this file pinned that word. It was
//       wrong: `datasetDate()` is the newest capture in the set the board was
//       read FROM (adapters/_shared/dataset-clock.js — "the date this capture
//       set was generated for"), not the moment of reading. The structure D6
//       fixed is untouched — one stamp, unconditional, with the answer's own
//       as-of named separately — but the NAME is corrected here rather than
//       left pinned, because a test that pins wrong copy keeps the defect
//       alive.
//
// No jsdom in this repo; §1 uses the same hand-rolled shim style as
// tests/islands.test.js / tests/chart-island.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const esm = (...p) => import('file://' + path.resolve(__dirname, '..', ...p));
const geoMap = () => esm('renderer', 'social', 'components', 'geo-map.js');

// ═════════════════════════════════════════════════════════════════════════════
// 0 · A MINIMAL DOM, ONLY AS WIDE AS `wireWorldMap` ACTUALLY REACHES
// ═════════════════════════════════════════════════════════════════════════════

class FakeClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(c) { this.set.add(c); }
  remove(c) { this.set.delete(c); }
  contains(c) { return this.set.has(c); }
  toggle(c, on) { if (on) this.add(c); else this.remove(c); }
}

class FakeEl {
  constructor(tag, attrs = {}) {
    this.tagName = tag;
    this.attrs = { ...attrs };
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.parent = null;
    this.listeners = new Map();
    this.classList = new FakeClassList(this);
    this.clientWidth = 1000;
    this.offsetWidth = 120;
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = v;
      }
      if (k === 'class') for (const c of String(v).split(/\s+/).filter(Boolean)) this.classList.add(c);
    }
  }

  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } return this; }

  getAttribute(name) {
    if (name === 'class') return Array.from(this.classList.set).join(' ');
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  setAttribute(name, v) { this.attrs[name] = v; }

  get descendants() {
    const out = [];
    for (const k of this.children) { out.push(k); out.push(...k.descendants); }
    return out;
  }

  // Only the three selector forms this module uses: '.cls', '[data-x]' and
  // '[data-x="v"]'. Anything else throws rather than silently matching nothing,
  // so a future selector added to geo-map.js fails loudly here.
  _matches(sel) {
    let m = /^\.([\w-]+)$/.exec(sel);
    if (m) return this.classList.contains(m[1]);
    m = /^\[([\w-]+)\]$/.exec(sel);
    if (m) return this.getAttribute(m[1]) != null;
    m = /^\[([\w-]+)="([^"]*)"\]$/.exec(sel);
    if (m) return this.getAttribute(m[1]) === m[2];
    throw new Error(`FakeEl: unsupported selector ${sel}`);
  }

  _matchesAny(sel) {
    if (/^[a-z]+$/.test(sel)) return this.tagName === sel;
    return this._matches(sel);
  }

  querySelectorAll(sel) { return this.descendants.filter((d) => d._matchesAny(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }

  get textContent() { return this._text || ''; }

  set textContent(v) { this._text = String(v); }

  closest(sel) {
    let n = this;
    while (n) { if (n._matches(sel)) return n; n = n.parent; }
    return null;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  /** Dispatch WITH bubbling, which is what a delegated listener depends on. */
  fire(type, target) {
    const e = { type, target: target || this, preventDefault() {} };
    let n = this;
    while (n) {
      for (const fn of (n.listeners.get(type) || [])) fn(e);
      n = n.parent;
    }
  }

  /** Non-bubbling, for mouseleave. */
  fireSelf(type, target) {
    const e = { type, target: target || this, preventDefault() {} };
    for (const fn of (this.listeners.get(type) || [])) fn(e);
  }
}

/**
 * One instrument: a map host holding two marks (a shaded country and a city
 * dot) and a ranked list holding three rows — the two linked places plus one
 * "not on map" row that reaches no mark.
 *
 * `tagged` builds the SPLIT form (map and list are siblings, each carrying the
 * same `data-geo-instrument="x"` value) — the shape Explore › Audience needs,
 * because its rhythm rules are keyed on direct children and it cannot take a
 * shared wrapper. `false` builds the single-subtree form the release panel uses.
 */
function buildInstrument({ tagged }) {
  const mkMark = (tag, key) => new FakeEl(tag, {
    'data-geo-key': key, 'data-v': `v-${key}`, 'data-n': `n-${key}`, 'data-s': `s-${key}`,
    'data-x': '10', 'data-y': '20',
  });
  const us = mkMark('path', 'us');
  const oslo = mkMark('g', 'oslo');
  const svg = new FakeEl('svg').append(us, oslo);
  const conn = new FakeEl('path', { class: 'conn' });
  const readout = new FakeEl('div', { class: 'wreadout' }).append(
    new FakeEl('div', { class: 'rv' }),
    new FakeEl('div', { class: 'rn' }),
    new FakeEl('div', { class: 'rs' }),
  );
  const wmap = new FakeEl('div', { class: 'wmap', 'data-wmap': 'm' }).append(svg, conn, readout);

  const rowUs = new FakeEl('div', { 'data-geo-row': 'us' });
  const rowOslo = new FakeEl('div', { 'data-geo-row': 'oslo' });
  const rowGhost = new FakeEl('div', { 'data-geo-row': 'atlantis' });

  const inst = tagged ? 'xa-geo' : '';
  const host = new FakeEl('section', tagged ? { 'data-geo-instrument': inst } : {}).append(wmap);
  const list = new FakeEl('div', tagged ? { 'data-geo-instrument': inst } : {})
    .append(rowUs, rowOslo, rowGhost);
  const root = tagged
    ? new FakeEl('div').append(host, list)
    : new FakeEl('div', { 'data-geo-instrument': '' }).append(host, list);

  return { root, host, list, wmap, us, oslo, rowUs, rowOslo, rowGhost, readout };
}

function withDocument(root, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const prev = globalThis.document;
  globalThis.document = {
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    querySelector: (sel) => root.querySelector(sel),
    getElementById: () => null,
  };
  try { return fn(); } finally {
    if (had) globalThis.document = prev; else delete globalThis.document;
  }
}

const readoutOf = (fx) => [
  fx.readout.querySelector('.rv').textContent,
  fx.readout.querySelector('.rn').textContent,
].join('|');

// ═════════════════════════════════════════════════════════════════════════════
// 1 · D1 — THE LINK RUNS BOTH WAYS
// ═════════════════════════════════════════════════════════════════════════════

for (const tagged of [false, true]) {
  const shape = tagged ? 'a SPLIT instrument (sibling map + list, shared tag)' : 'a single-subtree instrument';

  test(`D1 · map → list still lights the matching row (${shape})`, async () => {
    const { wireWorldMap } = await geoMap();
    const fx = buildInstrument({ tagged });
    withDocument(fx.root, () => {
      assert.ok(wireWorldMap(fx.host), 'the map wired');
      fx.host.fire('mouseover', fx.us);
      assert.ok(fx.rowUs.classList.contains('on'), 'the US row is lit');
      assert.ok(!fx.rowOslo.classList.contains('on'), 'and nothing else is');
      // S9 U6 LIFT: the highlight used to be written inline because no sheet
      // styled `.on` on a ranked row — the class alone was an invisible link.
      // It is now `[data-geo-row].on` in 11-geo-map.css, shared by BOTH
      // consumers of the instrument. The class is still only half the fact, so
      // the paint is still asserted — from the sheet.
      const sheet = require('fs').readFileSync(
        path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '11-geo-map.css'), 'utf8',
      );
      const rowRule = /\[data-geo-row\]\.on\s*\{([^}]*)\}/.exec(sheet);
      assert.ok(rowRule, 'the row highlight must be declared in 11-geo-map.css');
      assert.match(rowRule[1], /outline:/,
        'the row highlight is actually painted, not just classed');
    });
  });

  test(`D1 · list → map reads the place out — the half that was missing (${shape})`, async () => {
    const { wireWorldMap } = await geoMap();
    const fx = buildInstrument({ tagged });
    withDocument(fx.root, () => {
      wireWorldMap(fx.host);
      // THE REGRESSION THIS FILE EXISTS FOR: before the fix, hovering a ranked
      // row did nothing at all — no listener was ever bound to the rows.
      fx.list.fire('mouseover', fx.rowOslo);
      assert.strictEqual(readoutOf(fx), 'v-oslo|n-oslo', 'the map reads out the row\'s place');
      assert.ok(fx.oslo.classList.contains('on'), 'and its mark is lit');
      assert.ok(fx.rowOslo.classList.contains('on'), 'and so is the row itself');
      assert.ok(fx.wmap.classList.contains('hot'), 'the map enters its read state');

      // Moving to a row whose place reached NO mark clears rather than leaving
      // the previous place lit under a different name.
      fx.list.fire('mouseover', fx.rowGhost);
      assert.ok(!fx.oslo.classList.contains('on'), 'the stale mark is dropped');
      assert.ok(!fx.rowOslo.classList.contains('on'), 'and so is the stale row');
      assert.ok(!fx.rowGhost.classList.contains('on'), 'an unplaceable row lights nothing');
    });
  });

  test(`D1 · a pinned mark is not stolen by a row hover (${shape})`, async () => {
    const { wireWorldMap } = await geoMap();
    const fx = buildInstrument({ tagged });
    withDocument(fx.root, () => {
      wireWorldMap(fx.host);
      fx.host.fire('click', fx.us);                 // pin the US
      assert.strictEqual(readoutOf(fx), 'v-us|n-us');
      fx.list.fire('mouseover', fx.rowOslo);        // hover another row
      assert.strictEqual(readoutOf(fx), 'v-us|n-us', 'the pin holds — hover never overrides it');
    });
  });
}

test('D1 · the row listeners are bound ONCE per scope, and a shaded country keeps its hairline', async () => {
  const { wireWorldMap } = await geoMap();
  const fx = buildInstrument({ tagged: true });
  withDocument(fx.root, () => {
    wireWorldMap(fx.host);
    assert.strictEqual(fx.list.dataset.geoRowsBound, '1');
    assert.strictEqual((fx.list.listeners.get('mouseover') || []).length, 1);
    // The on-data hairline is `.wmap .land.on-data` in 11-geo-map.css (the S9 U6
    // lift), but the HIGHLIGHT is written inline, so clearing it must RESTORE
    // the same pair rather than blank it — the restore is byte-identical to the
    // sheet's own values, so either path leaves the country marked.
    fx.host.fire('mouseover', fx.us);
    // 2026-09-24 optimize-16 (U1 item 46): the highlight is a raised edge in a
    // deepened version of the map's accent, not the old near-black stroke.
    assert.strictEqual(fx.us.style.stroke, 'color-mix(in oklab, var(--accent) 70%, var(--text))', 'highlighted');
    fx.host.fireSelf('mouseleave');
    assert.strictEqual(fx.us.style.stroke, 'var(--rule-strong)', 'restored to the on-data hairline');
    assert.ok(!fx.rowUs.classList.contains('on'), 'and the row highlight is cleared');
  });
});

test('D1 · a list that opts out is simply not linked — nothing throws', async () => {
  const { wireWorldMap } = await geoMap();
  const fx = buildInstrument({ tagged: false });
  for (const r of [fx.rowUs, fx.rowOslo, fx.rowGhost]) { delete r.attrs['data-geo-row']; delete r.dataset.geoRow; }
  withDocument(fx.root, () => {
    assert.ok(wireWorldMap(fx.host));
    fx.host.fire('mouseover', fx.us);
    assert.strictEqual(readoutOf(fx), 'v-us|n-us', 'the map still reads out on its own');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2 · D2 — EXPLORE › AUDIENCE: KEY PARITY AND THE INSTRUMENT MARKER
// ═════════════════════════════════════════════════════════════════════════════

test('D2 · every ranked-row key the Audience panel emits exists as a mark on its own map', async () => {
  const { geoRowKey } = await esm('renderer', 'social', 'screens', 'explore', 'audience.js');
  const { geoPointsFromRows, worldMapHTML } = await geoMap();

  const countries = [
    { name: 'United States', code: 'US', value: 900 },
    { name: 'Germany', code: 'DE', value: 300 },
    { name: 'Poland', code: 'PL', value: 40 },
  ];
  // Two cities in ONE country — the case the old key scheme collapsed, because
  // a city dot was keyed by the COUNTRY code it was captured under, so every US
  // city shared the key "us" (and collided with the US country shape besides).
  // Coordinates are given explicitly so this asserts KEY DERIVATION and not the
  // gazetteer's coverage.
  const cities = [
    { name: 'Chicago', code: 'US', region: 'Illinois', value: 120, lat: 41.88, lon: -87.63 },
    { name: 'Austin', code: 'US', region: 'Texas', value: 90, lat: 30.27, lon: -97.74 },
    { name: 'Oslo', code: 'NO', region: '', value: 60, lat: 59.91, lon: 10.75 },
  ];
  const html = worldMapHTML(
    geoPointsFromRows({ top_countries: countries, top_cities: cities }, { unitWord: 'listeners' }),
    { id: 'aud', cluster: 0 },
  );
  const marks = new Set((html.match(/data-geo-key="([^"]*)"/g) || [])
    .map((m) => m.slice('data-geo-key="'.length, -1)));

  const cKeys = countries.map((r) => geoRowKey(r, 'country', false));
  const tKeys = cities.map((r) => geoRowKey(r, 'city', false));
  assert.deepStrictEqual(cKeys, ['us', 'de', 'pl']);
  assert.deepStrictEqual(tKeys, ['chicago', 'austin', 'oslo'], 'a city keys on ITS OWN name');
  assert.strictEqual(new Set(cKeys.concat(tKeys)).size, 6, 'six places, six distinct keys');
  for (const k of cKeys.concat(tKeys)) {
    assert.ok(marks.has(k), `the map carries a mark keyed "${k}"`);
  }
});

test('D2 · a Pandora ZIP3 row keys to the mark the map composes for it', async () => {
  const { geoRowKey } = await esm('renderer', 'social', 'screens', 'explore', 'audience.js');
  const { geoPointsFromRows, worldMapHTML } = await geoMap();
  const rows = [{ name: 'ZIP3-606', code: 'ZIP3-606', value: 40 }];
  const [pt] = geoPointsFromRows(
    { top_countries: rows, top_cities: [] }, { unitWord: 'listeners', isZip: true },
  );
  const key = geoRowKey(rows[0], 'country', true);
  assert.strictEqual(key, 'zip3 606');
  // A ZIP3 is a CITY-kind mark, so the map keys it by the label it composes —
  // never by the 'US' it is nested under, which would key every prefix alike.
  assert.strictEqual(pt.kind, 'city');
  assert.strictEqual(String(pt.name).toLowerCase(), key);
  // With a coordinate it reaches the map under exactly that key. Without one it
  // is "not on map" and links to nothing, which is the honest outcome.
  const html = worldMapHTML([{ ...pt, lat: 41.88, lon: -87.63 }], { id: 'zip', cluster: 0 });
  assert.ok(html.includes(`data-geo-key="${key}"`), 'the postal mark carries the same key');
});

test('D2 · the Audience geography block declares its instrument on BOTH halves, and its rows opt in', async () => {
  // A source assertion, deliberately: the panel body is reachable only through
  // a full segment VM, and what is being pinned here is a MARKUP CONTRACT that
  // the DOM test above already proves the behaviour of.
  const fs = require('fs');
  // 2026-09-25 optimize-16 w2a1: the 1.6 Where section (screens/explore/
  // audience/where.js) tags ONE instrument wrapper that holds both halves —
  // the map's host and the ranked lists — so the map finds every row through
  // the same tag; the lists re-render inside it when the scrubber moves.
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'audience', 'where.js'), 'utf8',
  );
  assert.match(src, /class="aud-geo-r" data-geo-row="\$\{e\(geoRowKey\(/,
    'every ranked row carries the link key, escaped');
  assert.match(src, /class="aud-where" data-geo-instrument="\$\{GEO_INST\}"/,
    'the instrument wrapper is tagged');
  assert.match(src, /<div class="aud-where__map">[^`]*?<\/header>\$\{map/, 'the map host sits inside it');
  assert.match(src, /\+ whereLists\(cur, idx, cmpIdx, o\)/, 'and so do the lists');
});

// ═════════════════════════════════════════════════════════════════════════════
// 3 · D3 — THE RELEASE GEOGRAPHY NOTE WRAPS, WHOLE, ONCE
// ═════════════════════════════════════════════════════════════════════════════

function geoVM(over = {}) {
  return {
    geo: {
      unread: false,
      available: true,
      title: 'The Quiet Acres',
      platformKey: 'apple_music',
      platformName: 'Apple Music',
      capturedAt: '2026-08-23',
      asOfLabel: 'Aug 23',
      source: 'per-song capture',
      scopeUsed: 'country',
      remainderCount: 0,
      homeName: null,
      metroNames: [],
      ranked: [
        { name: 'United States', value: 900, sharePct: 74.2, onMap: true, dataKey: 'us' },
        { name: 'Poland', value: 40, sharePct: 3.3, onMap: true, dataKey: 'pl' },
      ],
      topN: [
        { name: 'United States', value: 900, sharePct: 74.2, onMap: true, dataKey: 'us' },
        { name: 'Poland', value: 40, sharePct: 3.3, onMap: true, dataKey: 'pl' },
      ],
      points: [
        { kind: 'country', iso: 'US', name: 'United States', value: 900, lat: 39.8, lon: -98.6 },
        { kind: 'country', iso: 'PL', name: 'Poland', value: 40, lat: 52.1, lon: 19.4 },
      ],
      ...over,
    },
  };
}

// 2026-09-24 optimize-16 U2b: clause reworded — "one capture" became false once a 2nd capture day landed.
const CLAUSE = 'latest capture only — earlier captures are not compared';

test('D3 · the as-of note wraps instead of running off the pane, and the honesty clause survives whole', async () => {
  const { renderReleaseGeoSection } = await esm(
    'renderer', 'social', 'screens', 'music', 'release', 'geo-section.js',
  );
  const html = renderReleaseGeoSection(geoVM(), { releaseDetail: { geoExpanded: false } });

  const note = /<span class="sg-sec-note ([\w-]+)"[^>]*>([^<]*)<\/span>/.exec(html);
  assert.ok(note, 'the note is rendered in the section head');
  // S9 U6 LIFT: the wrapping override moved from an inline `style` on this span
  // into `22-music-release.css`. The FACT is unchanged and still asserted — it
  // is now read from the sheet the class points at rather than the attribute.
  const fs2 = require('fs');
  const sheet = fs2.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '22-music-release.css'), 'utf8',
  );
  const rule = new RegExp(`\\.${note[1]}\\s*\\{([^}]*)\\}`).exec(sheet);
  assert.ok(rule, `the note's class .${note[1]} must be declared in 22-music-release.css`);
  assert.match(rule[1], /white-space:\s*normal/,
    'it overrides `.sg-sec-note { white-space: nowrap }` — the rule that cut it');
  assert.match(rule[1], /max-width:\s*\d+ch/, 'and is capped so it wraps rather than crowding the title');

  // The whole sentence, in order, and the clause that matters LAST and INTACT.
  assert.match(note[2], /Apple Music · per-song capture · as of Aug 23/);
  assert.ok(note[2].includes(CLAUSE), 'the honesty clause is present, whole');
  assert.ok(!/text-overflow\s*:\s*ellipsis/.test(rule[1]),
    'and it is never truncated — an honesty clause that ends in an ellipsis is not one');

  // Once. Passing both `note` and `control` would have printed it twice.
  const occurrences = html.split(CLAUSE).length - 1;
  assert.strictEqual(occurrences, 1, 'the note is rendered exactly once');
});

test('D3 · the section still carries its ONE provenance glyph, after the note', async () => {
  const { renderReleaseGeoSection } = await esm(
    'renderer', 'social', 'screens', 'music', 'release', 'geo-section.js',
  );
  const html = renderReleaseGeoSection(geoVM(), {});
  assert.strictEqual((html.match(/class="whyq"/g) || []).length, 1, 'exactly one ⓘ');
  assert.ok(html.indexOf('sg-sec-note') < html.indexOf('class="whyq"'), 'note first, glyph after');
  // And the panel is still one instrument with its rows opted in (D1's other
  // consumer).
  assert.match(html, /class="geo-panel" data-geo-instrument/);
  assert.match(html, /class="geo-row" data-geo-row="us"/);
});

test('D3 · the absent and unread branches are unchanged by the note rework', async () => {
  const { renderReleaseGeoSection } = await esm(
    'renderer', 'social', 'screens', 'music', 'release', 'geo-section.js',
  );
  assert.match(renderReleaseGeoSection({ geo: { unread: true } }, {}), /could not be read/i);
  assert.match(
    renderReleaseGeoSection({ geo: { unread: false, available: false } }, {}),
    /No per-song geography captured/i,
  );
  assert.doesNotThrow(() => renderReleaseGeoSection(null, null));
});

// ═════════════════════════════════════════════════════════════════════════════
// 4 · D6 — TWO DATES, TWO NAMES
// ═════════════════════════════════════════════════════════════════════════════

async function pinDef() {
  const board = await esm('renderer', 'social', 'screens', 'today', 'board.js');
  await esm('renderer', 'social', 'screens', 'today', 'widgets', 'explore-pin.js');
  return board.getWidget('explore-pin');
}

const ANSWER = {
  kind: 'value',
  sentence: 'Daydreamer grew the most over the last 90 days',
  why: null,
  val: 1234,
  signed: true,
  unit: 'monthly listeners gained · Daydreamer · last 90 days',
  asOf: '2026-08-01',
  series: [],
  prov: 'Ranked across 12 releases.',
};

test('D6 · the card stamp is the board\'s shared DATASET date, never the answer\'s capture date', async () => {
  const def = await pinDef();
  const { datasetDate } = await esm('renderer', 'social', 'adapters', '_shared', 'dataset-clock.js');
  const read = datasetDate();
  // Both with and without an answer in play: the stamp must not depend on data
  // the reader cannot see.
  assert.strictEqual(def.stamp({ investigation: null }), read);
  assert.strictEqual(def.stamp({ investigation: 'inv-1' }), read);
  assert.notStrictEqual(ANSWER.asOf, read, 'the fixture keeps the two dates genuinely different');
});

function savedRecord(over = {}) {
  return {
    id: 'inv-1',
    accountId: 'acct-1',
    name: 'Winter growth',
    family: 'growth',
    params: { win: '365', rank: 'gained' },
    segment: 'investigations',
    personaId: null,
    personaName: '',
    personaMissing: false,
    hiddenPlatforms: [],
    question: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

function withWindowApi(api, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = { api };
  return Promise.resolve().then(fn)
    .finally(() => { if (had) globalThis.window = prev; else delete globalThis.window; });
}

test('D6 · the answer\'s own capture date is not dropped — it is NAMED in the ⓘ, beside the dataset date', async () => {
  const def = await pinDef();
  const { datasetDate } = await esm('renderer', 'social', 'adapters', '_shared', 'dataset-clock.js');
  const rec = savedRecord();
  const api = {
    v2: {
      investigations: { list: async () => ({ investigations: [rec], generatedAt: '2026-08-01T00:00:00.000Z' }) },
      discography: {
        load: async () => ({
          releases: [{
            id: 'r1', title: 'Daydreamer', releaseDate: '2026-01-01',
            total: 1000, weekAbs: 400, weekAnchorDate: '2025-12-01', spark: [],
          }],
        }),
      },
    },
  };
  await withWindowApi(api, async () => {
    const data = await def.load({ investigation: 'inv-1' }, { accountId: 'acct-1' });
    assert.ok(data.answer, 'the question re-ran');
    const note = def.note({ investigation: 'inv-1' });
    // BOTH dates, each labelled for what it is. This is the whole of the fix:
    // the shared stamp is the dataset date, and the capture the answer rests
    // on is stated here rather than silently substituted into that stamp.
    // M2 defect 11: the stamp is named DATASET date, and explicitly not a read
    // time — the clock it comes from carries no wall-clock read at all.
    assert.match(note, /dataset date/i, 'the ⓘ names the stamp for what it is');
    assert.match(note, /not the time it was read/i,
      'and says plainly what it is NOT, since "as of" invites the wrong reading');
    assert.doesNotMatch(note, /the read date/i,
      'datasetDate() is the newest capture in the set, never the moment of reading');
    assert.ok(note.includes(datasetDate()), 'and prints it');
    if (data.answer.asOf) {
      assert.match(note, /rests on captures as of/i, 'and names the answer\'s own capture date');
      assert.ok(note.includes(data.answer.asOf));
    } else {
      assert.match(note, /no capture date of its own/i, 'or says plainly that it carried none');
    }
    // The re-run contract sentence is still there — this fix added to the note,
    // it did not displace what the note already had to say.
    assert.match(note, /RE-RUN, never stored/);
    // And the stamp is STILL the dataset date with a live answer in the cache.
    assert.strictEqual(def.stamp({ investigation: 'inv-1' }), datasetDate());
  });
});

test('D6 · the unit line ellipsises and keeps its full text; the ANSWER figure is never cut', async () => {
  const def = await pinDef();
  const html = def.render(
    { investigation: 'inv-1' }, { size: '2x1' },
    { read: true, count: 1, id: 'inv-1', answer: ANSWER },
  );
  assert.match(html, /\+1,234/, 'the figure is printed in full');
  // RIGHT edge: the unit is a LABEL, so it may ellipsise — and must then carry
  // its whole text in `title` so nothing is actually lost.
  const unit = /<div class="xpu" title="([^"]*)"[^>]*>([^<]*)<\/div>/.exec(html);
  assert.ok(unit, 'the unit line carries its full text in `title`');
  assert.strictEqual(unit[1], ANSWER.unit);
  // S9 U6 LIFT: what rode as inline `style` here now lives in 22-today-w5.css
  // under `.xp-tight`. Same facts, read from the sheet the class points at.
  assert.match(html, /class="xp xp-tight"/, 'the card opts into the tightened rule set');
  const w5 = require('fs').readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '22-today-w5.css'), 'utf8',
  );
  const unitRule = /\.xp\.xp-tight \.xpu\s*\{([^}]*)\}/.exec(w5);
  assert.ok(unitRule, '.xp.xp-tight .xpu must be declared in 22-today-w5.css');
  assert.match(unitRule[1], /text-overflow:\s*ellipsis/);
  assert.match(unitRule[1], /overflow:\s*hidden/);
  // BOTTOM edge: the leading is tightened rather than the content dropped.
  const figRule = /\.xp\.xp-tight \.xpv\s*\{([^}]*)\}/.exec(w5);
  assert.ok(figRule, '.xp.xp-tight .xpv must be declared in 22-today-w5.css');
  assert.match(figRule[1], /line-height:\s*1\.05/);
  // And the claim itself is untouched: the figure has no truncation of any kind
  // on it. (The title — which IS the answer sentence, this template's B13
  // exception — is covered in tests/saved-investigations-reproduce.js.)
  assert.ok(!/text-overflow|white-space/.test(/<div class="xpv[^>]*>/.exec(html)[0]),
    'the figure never ellipsises and never clips');
});

test('D6 · zero inline on* handlers survive the layout fix', async () => {
  const def = await pinDef();
  const html = def.render(
    { investigation: 'inv-1' }, { size: '2x1' },
    { read: true, count: 1, id: 'inv-1', answer: { ...ANSWER, unit: '"><img src=x onerror=alert(1)>' } },
  );
  const attrPositions = (h) => (h.match(/<[^>]*>/g) || []).join(' ').replace(/"[^"]*"/g, '""');
  assert.ok(!/\son[a-z]+\s*=/i.test(attrPositions(html)), 'no inline event handler attribute');
  assert.ok(!/<img/i.test(html), 'the payload never becomes a tag — in the body or in `title`');
});
