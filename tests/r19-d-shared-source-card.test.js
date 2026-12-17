'use strict';

// tests/r19-d-shared-source-card.test.js — 1.9 Plan D, Group 0, Task 1.
// adapters/_shared/source-card.js turns a number's sourceFacts (Plan E) into
// the kit source card's options, in plain words. Both empty forms of
// sourceFacts give no card; one missing fact prints "Not recorded".

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let SC;
let KIT;
let PF;
let POP;
let popContent;
test.before(async () => {
  SC = await import(url('adapters', '_shared', 'source-card.js'));
  KIT = await import(url('components', 'kit', 'index.js'));
  PF = await import(url('lib', 'passport-format.js'));
  POP = await import(url('components', 'popover.js'));
  ({ popContent } = await import(url('components', 'popover-content.js')));
});

const FACTS = {
  source: 'scrape', capturedAt: '2026-11-09T22:12:00.000Z',
  capturedBy: { peerId: 'peer-al', label: 'Studio Mac' },
  dataThrough: '2026-11-07', dataThroughBasis: 'reported', precision: 'exact', basis: 'lifetime',
};
const SEVEN_NULLS = { source: null, capturedAt: null, capturedBy: null, dataThrough: null, dataThroughBasis: null, precision: null, basis: null };

test('the seven keys become the six card facts, in words', () => {
  assert.deepEqual(SC.sourceCardFrom(FACTS, { id: 'src-spotify-listeners', platform: 'Spotify' }), {
    id: 'src-spotify-listeners', glyph: 'exact', source: 'Spotify, read on screen',
    capturedAt: '2026-11-09T22:12:00.000Z', capturedBy: 'Studio Mac',
    dataThrough: `${PF.fmtDay('2026-11-07')}, as the service states it`,
    precision: 'Exact, as the service shows it · Lifetime total',
    basis: null, runGaps: null, sentence: '',
  });
});
test('every source in words; without a platform the first letter is capitalised', () => {
  const s = (source, platform) => SC.sourceCardFrom({ ...SEVEN_NULLS, source }, { id: 'x', platform }).source;
  assert.equal(s('scrape'), 'Read on screen');
  assert.equal(s('api'), 'Read from the service');
  assert.equal(s('imported', 'Spotify'), 'Spotify, imported from a file');
  assert.equal(s('passive'), 'Read while you browsed');
  assert.equal(s('manual'), 'Typed in by hand');
  assert.equal(SC.sourceCardFrom({ ...SEVEN_NULLS, precision: 'exact' }, { id: 'x' }).source, '');
});
test('glyph: rounded wins, then the source, else unknown', () => {
  const g = (f) => SC.sourceCardFrom({ ...SEVEN_NULLS, ...f }, { id: 'x' }).glyph;
  assert.equal(g({ source: 'scrape', precision: 'rounded' }), 'rounded');
  assert.equal(g({ source: 'imported', precision: 'exact' }), 'imported');
  assert.equal(g({ source: 'api', precision: 'exact' }), 'exact');
  assert.equal(g({ source: 'manual', precision: 'exact' }), 'manual');
  assert.equal(g({ source: 'passive', precision: 'exact' }), 'passive');
  assert.equal(g({ source: null, precision: 'exact' }), 'unknown');
  for (const k of ['rounded', 'imported', 'exact', 'manual', 'passive', 'unknown']) assert.ok(KIT.SOURCE_GLYPHS.includes(k));
});
test('each data-through basis in plain words; the codes never show', () => {
  for (const [b, words] of [['assumed', ', the day before it was read'], ['read-day', ', the day it was read'], [null, '']]) {
    const o = SC.sourceCardFrom({ ...FACTS, dataThroughBasis: b }, { id: 'x' });
    assert.equal(o.dataThrough, PF.fmtDay('2026-11-07') + words);
    assert.doesNotMatch(KIT.sourceCard(o), /read-day|reported\b/);
  }
});
test('precision words; rounded says so; a phrase basis passes as words; nothing branches on it', () => {
  assert.equal(SC.sourceCardFrom({ ...FACTS, basis: 'comments this Mac holds' }, { id: 'x' }).precision,
    'Exact, as the service shows it · Comments this Mac holds');
  assert.equal(SC.sourceCardFrom({ ...FACTS, precision: 'rounded', basis: 'window' }, { id: 'x' }).precision,
    'Rounded by the service · Over one window');
  assert.equal(SC.sourceCardFrom({ ...FACTS, precision: null, basis: null }, { id: 'x' }).precision, '');
});
test('review focus 1: both empty forms give no card; one missing fact says Not recorded', () => {
  assert.equal(SC.sourceCardFrom(null, { id: 'x' }), null);
  assert.equal(SC.sourceCardFrom(undefined, { id: 'x' }), null);
  assert.equal(SC.sourceCardFrom('scrape', { id: 'x' }), null);
  assert.equal(SC.sourceCardFrom(SEVEN_NULLS, { id: 'x' }), null);
  assert.equal(SC.sourceCardFrom({}, { id: 'x' }), null);
  const html = KIT.sourceCard(SC.sourceCardFrom({ ...FACTS, capturedBy: null }, { id: 'x' }));
  assert.match(html, /Captured by<\/dt><dd class="kit-source-card__value is-missing">Not recorded/);
});
test('a Mac with no label is said so; run gaps come from the resolver only when not given', () => {
  assert.equal(SC.sourceCardFrom({ ...FACTS, capturedBy: { peerId: 'p2', label: null } }, { id: 'x' }).capturedBy, 'A Mac with no name on record');
  SC.setRunGapsResolver((importId) => (importId === 'imp-7' ? [{ part: 'Places', reason: 'it did not load' }] : null));
  try {
    assert.deepEqual(SC.sourceCardFrom(FACTS, { id: 'x', importId: 'imp-7' }).runGaps, [{ part: 'Places', reason: 'it did not load' }]);
    assert.deepEqual(SC.sourceCardFrom(FACTS, { id: 'x', importId: 'imp-7', runGaps: [] }).runGaps, []);
    assert.equal(SC.sourceCardFrom(FACTS, { id: 'x', importId: 'imp-7', runGaps: null }).runGaps, null);
    assert.equal(SC.sourceCardFrom(FACTS, { id: 'x' }).runGaps, null, 'no import id, no lookup');
    SC.setRunGapsResolver(() => { throw new Error('boom'); });
    assert.equal(SC.sourceCardFrom(FACTS, { id: 'x', importId: 'imp-7' }).runGaps, null);
  } finally {
    SC.setRunGapsResolver(null);
  }
  assert.equal(SC.sourceCardFrom(FACTS, { id: 'x', importId: 'imp-7' }).runGaps, null);
});
test('collectSourceCards drops empty cards and refuses a repeated id', () => {
  const m = SC.collectSourceCards([{ id: 'a', facts: FACTS }, { id: 'b', facts: null }]);
  assert.ok(m instanceof Map);
  assert.deepEqual([...m.keys()], ['a']);
  assert.throws(() => SC.collectSourceCards([{ id: 'a', facts: FACTS }, { id: 'a', facts: FACTS }]), /two cards share the id "a"/);
  assert.equal(SC.sourceCardId('spotify', 'Monthly listeners'), 'src-spotify-monthly-listeners');
  assert.equal(SC.sourceCardId('Instagram', 'Reach (28 days)'), 'src-instagram-reach-28-days-');
});
test('the popover engine builds the card from the map', async () => {
  const restore = install(new KitDocument(), { MutationObserver: class { observe() {} disconnect() {} } });
  try {
    POP.__resetPopoverForTest();
    POP.initPopover();
    POP.setPopoverContext({ sourceCards: SC.collectSourceCards([{ id: 'src-a', facts: FACTS, platform: 'Spotify' }]) });
    const html = popContent('src:src-a', POP.getPopoverContext());
    assert.match(html, /Spotify, read on screen/);
    assert.match(html, /id="src-a"/);
  } finally {
    POP.setPopoverContext(null);
    POP.__resetPopoverForTest();
    restore();
  }
});
test('purity: imports only fmtDay and SOURCE_GLYPHS; no window, no DOM', () => {
  const src = require('node:fs').readFileSync(path.join(SOCIAL, 'adapters', '_shared', 'source-card.js'), 'utf8');
  const imports = [...src.matchAll(/^import .* from '([^']+)';/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ['../../components/kit/source-card.js', '../../lib/passport-format.js']);
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ''), /\bwindow\.|\bdocument\.|globalThis/);
});
