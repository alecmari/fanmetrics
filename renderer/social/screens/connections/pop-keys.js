// screens/connections/pop-keys.js — Connections' ⓘ content-key registry (U-60).
//
// U-10's contract: a screen's `screens/<screen>/pop-keys.js` calls
// registerPopKeys ONCE, at import time (screens/connections/index.js imports
// this module for that side effect only). Duplicate registration THROWS by
// design, so no second screen can quietly take one of these keys.
//
// WHY THESE SEVEN KEYS EXIST AT ALL. The artifact carries almost all of its
// caveats in `title=` on a `.hz` element, and that idiom is ported as drawn
// wherever the element is a statement the reader can hover. It is NOT ported
// where the sentence is the only thing standing between a reader and a wrong
// conclusion about MISSING data — a `title` on a non-focusable `<span>` is a
// reason nobody can reach by keyboard, and an unreachable reason is the same
// failure as no reason at all (U-12's SD-U12-1, same call). Every key below is
// one of those: the sentence that says why a number is absent.
//
// EVERY ONE HAS A REAL OPENER ON THE SURFACE:
//   conn:thresholds      the disabled thresholds chip on every card (card.js)
//   conn:cadence         the `◇ no cadence` run in the freshness line (card.js)
//   conn:freshness-gate  the `◇ no freshness row` chip (card.js)
//   conn:peer-dedup      the peer chip, where a peer is named (card.js)
//   conn:coverage        the three-glyph legend under the board (view.js)
//   conn:framing         the capture-first framing line in the filter bar (view.js)
//   conn:meter           the meter's three states, from the group notes (view.js)
//
// No DOM, no await, no window.api, no wall clock. Every string ships through
// U-10's own escaping builders (popKicker / popBody / popMeta / popList).

import {
  registerPopKeys, popKicker, popBody, popMeta, popList,
} from '../../components/popover-content.js';
import {
  COVERAGE_NEVER_EACH_OTHER, NOT_CAPTURED_NOT_ZERO, COVERAGE_MEANING,
} from '../../lib/typed-null.js';
import {
  THRESHOLDS_ABSENT_REASON,
  CADENCE_ABSENT_REASON,
  FRESHNESS_GATE_REASON,
  PEER_DEDUP_ABSENT_REASON,
  CAPTURE_FIRST_FRAMING,
  CONNECTIONS_WIN_DAYS,
  CAPTURE_WINDOWS,
} from '../../adapters/connections-adapter.js';

const SPOTIFY_WINDOW = CAPTURE_WINDOWS.spotify;

registerPopKeys({
  // D-09. The register forbids a global constant and requires each connection
  // to be graded against ITS OWN threshold; where the day-counts are not
  // recorded, this is the sentence that says so instead of printing a number.
  'conn:thresholds': () => popKicker('Health thresholds')
    + popBody(THRESHOLDS_ABSENT_REASON)
    + popMeta('Where a median cadence IS recorded, the warn and error lines are derived from that connection’s own '
      + 'cadence and the chip names it as the source. Nothing is compared against another connection.'),

  // D-09's other half: why a median is refused rather than estimated.
  'conn:cadence': () => popKicker('Capture cadence')
    + popBody(CADENCE_ABSENT_REASON)
    + popMeta('◇ no cadence is a state this board draws, not a gap it fell into. A cadence appears the moment a '
      + 'series of capture dates exists for this connection to take a median over.'),

  // D-10. A closed gate is not an empty roster and not a zero.
  'conn:freshness-gate': () => popKicker('Freshness row')
    + popBody(FRESHNESS_GATE_REASON)
    + popMeta('The capture date this card shows, where it has one, is derived from the daily snapshot lane instead. '
      + 'That is a different lane with a different meaning, and the card names which one answered.'),

  // D-U60-1. The peer that won is named; how many collapsed behind it is not.
  'conn:peer-dedup': () => popKicker('Peer rows')
    + popBody(PEER_DEDUP_ABSENT_REASON)
    + popMeta('The freshest peer row wins and becomes the one canonical row. That rule is unchanged; only the count '
      + 'of rows it displaced is unrecorded.'),

  // A4 · the four-state coverage vocabulary, documented without collapsing it.
  // The legend under the board PRINTS three of the four (this ledger has no
  // `recovered` state); this popover documents the vocabulary itself.
  'conn:coverage': () => popKicker('Three states, three glyphs')
    + popBody(COVERAGE_NEVER_EACH_OTHER)
    + popList([
      { glyph: '0', strong: 'captured zero', text: COVERAGE_MEANING.connections['true-zero'] },
      { glyph: '◇', strong: 'not captured', text: COVERAGE_MEANING.connections['not-captured'] },
      { glyph: '⊘', strong: 'filtered out', text: COVERAGE_MEANING.connections.withheld },
    ])
    + popMeta(NOT_CAPTURED_NOT_ZERO),

  // RUL-10 · the capture-first framing, carried as data by the adapter so no
  // view can paraphrase it away. "the currently designated writer", never a
  // frozen machine name.
  'conn:framing': () => popKicker(CAPTURE_FIRST_FRAMING.headline)
    + popBody(CAPTURE_FIRST_FRAMING.body)
    + popMeta('Social sweeps are written by ' + CAPTURE_FIRST_FRAMING.writer
      + '; every other device, including this one, receives that data by sync and holds no controls for it.'),

  // The meter's three states, and why they are three and not one.
  'conn:meter': () => popKicker('Capture or lose')
    + popBody('A stated window measures how long a platform’s own artist dashboard still OFFERS a day of data. '
      + 'Spotify publishes a rolling ' + SPOTIFY_WINDOW.days + '-day window over ' + SPOTIFY_WINDOW.what
      + '. No other surface in this ledger publishes one.')
    + popList([
      { glyph: '▮', strong: 'a window bar', text: 'a real, stated retention window with elapsed days and days left.' },
      { glyph: '◇', strong: 'window not recorded', text: 'the app stores no retention window for this source; whether the data is still offered is not claimed either way.' },
      { glyph: '◇', strong: 'never captured', text: 'no capture has ever landed, so there is no elapsed window to measure. Not captured, not 0.' },
    ])
    + popMeta('The run rail beside it is a different axis: ' + CONNECTIONS_WIN_DAYS + ' days ending on this '
      + 'snapshot’s own newest capture date, never on the clock of the machine you are reading this on.'),
});
