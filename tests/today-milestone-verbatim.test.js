'use strict';

// today-milestone-verbatim.test.js — CAP-FU-1 (POLISH ITER-1, lane L04).
//
// THE RULE: the TODAY board's `milestones` widget renders a milestone string
// EXACTLY as the capture record stores it. No re-templating, no re-casing, no
// truncation, no derived phrasing, no added words. The renderer may escape the
// string for transport and it may place it; the text node the owner reads must
// be byte-identical to `row.ttl`.
//
// WHY A TEST AND NOT A GLANCE: `crossings()` in the widget is parked at `null`
// (D-01 — the detector-pass read model that produces a crossing does not exist
// yet), so the row branch has no live caller and cannot be caught on the rig.
// The row renderer is exported (`milestoneRowHTML`) precisely so the guarantee
// is held from the moment the read model lands rather than re-derived then.
//
// DESIGN-STANDARD §10 (honesty grammar as design law) read at the string level:
// a face that says something the record does not is asserting a milestone that
// was never captured.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

/** The rendered text of one element class, with entities decoded. */
function textOf(html, cls) {
  const m = new RegExp('<div class="' + cls + '">([\\s\\S]*?)</div>').exec(html);
  if (!m) return null;
  return m[1]
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

async function loadMilestones() {
  // The widget module self-registers against board.js, which needs no DOM.
  return import(rendererUrl('screens/today/widgets/milestones.js'));
}

test('CAP-FU-1 · a milestone string is rendered verbatim from the record', async () => {
  const { milestoneRowHTML } = await loadMilestones();
  assert.equal(typeof milestoneRowHTML, 'function',
    'the row renderer is exported so the verbatim rule can be pinned');

  const STORED = [
    // ordinary sentence case — must not be up-cased or title-cased
    'Passed 10,000 monthly listeners on Spotify',
    // already lower — must not be sentence-cased
    'crossed 1,000 followers on instagram',
    // ALL CAPS in the record — must not be down-cased
    'REACHED 500,000 STREAMS',
    // punctuation, typographic apostrophe, en dash, ampersand
    'Elias Thorne’s “September” — 25,000 plays & counting',
    // long enough that any truncation would show
    'Crossed one hundred thousand lifetime streams across every connected platform '
      + 'in a single capture interval, which is the longest sentence the record holds',
    // leading/trailing whitespace is part of the stored value, not ours to trim
    '  padded milestone  ',
  ];

  for (const ttl of STORED) {
    const html = milestoneRowHTML({ ttl, stampLabel: 'crossed Aug 12' }, '2x1');
    assert.equal(textOf(html, 'ttl'), ttl,
      'rendered milestone text must equal the stored string exactly: ' + JSON.stringify(ttl));
    // and the stamp label is likewise the record's own display string
    assert.equal(textOf(html, 'stamp'), 'crossed Aug 12',
      'the crossed/detected stamp is the record\'s own label, not a re-format');
  }
});

test('CAP-FU-1 · escaping is transport only — markup in the record cannot execute', async () => {
  const { milestoneRowHTML } = await loadMilestones();
  const ttl = '<img src=x onerror="alert(1)"> & "quoted" milestone';
  const html = milestoneRowHTML({ ttl, stampLabel: '' }, '2x1');

  assert.ok(!html.includes('<img'), 'raw markup from the record is never emitted as markup');
  // `onerror=` survives as TEXT (it is part of the stored string); what must not
  // survive is the quoting that would make it an attribute.
  assert.ok(!/onerror="/.test(html), 'no event attribute survives into the card');
  assert.ok(!/[<>]/.test(html.replace(/<\/?(?:div|span)[^>]*>/g, '')),
    'no angle bracket from the record reaches the markup unescaped');
  assert.equal(textOf(html, 'ttl'), ttl,
    'the DECODED text is still byte-identical to the stored string — escaping encodes, it does not rewrite');
});

test('CAP-FU-1 · the 1x1 size drops the stamp slot, never the milestone', async () => {
  const { milestoneRowHTML } = await loadMilestones();
  const ttl = 'Passed 10,000 monthly listeners on Spotify';
  const small = milestoneRowHTML({ ttl, stampLabel: 'crossed Aug 12' }, '1x1');

  assert.equal(textOf(small, 'ttl'), ttl,
    'the budgeted size still prints the milestone in full — a budget drops a SLOT, never words');
  assert.equal(textOf(small, 'stamp'), null,
    '1x1 drops the crossed/detected stamp (it lives in the method note at that size)');
});

test('CAP-FU-1 · an absent milestone string renders nothing rather than a stand-in', async () => {
  const { milestoneRowHTML } = await loadMilestones();
  for (const bad of [undefined, null, {}, { ttl: null }, { ttl: undefined }]) {
    const html = milestoneRowHTML(bad, '2x1');
    assert.equal(textOf(html, 'ttl'), '',
      'a record with no milestone string yields an empty slot, never invented phrasing');
    assert.ok(!/undefined|null|—|N\/A/.test(html),
      'no placeholder token is substituted for a missing string: ' + html);
  }
});
