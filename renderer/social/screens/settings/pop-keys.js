// screens/settings/pop-keys.js — U-70: Settings' ⓘ registry (chassis keys).
//
// Registered ONCE, at import time, through U-10's registry door
// (`components/popover-content.js`). Duplicate registration THROWS there by
// design, so this module is imported by exactly one place —
// `screens/settings/index.js`.
//
// FOUR CHASSIS KEYS. They document the surface's own mechanisms — the state
// vocabulary, the freshness rule, the two provenance lines — and they are the
// only ⓘ this unit owns. Every ROW's own explanation stays on the row, in its
// `.sn-help` line and its `.hz` title, per SLOT S4: "methodology and consequence
// copy lives in the row's own help line, never as a paragraph of preamble above
// the controls." Section units register their own row-level keys alongside
// these, under their own prefixes.
//
// NOTHING HERE READS DATA. Every sentence below is a statement about how this
// screen works, which is a fact about the build and not a claim about a
// capture — so there is no VM to be absent and no number to be invented.

import {
  registerPopKeys, popKicker, popBody, popMeta, popList,
} from '../../components/popover-content.js';
import { GLYPH_MARKS, GLYPH_KEYS } from '../../components/stamp.js';

const ENTRIES = {
  // ── the six-glyph state vocabulary ──────────────────────────────────────
  // Built FROM the one table (components/stamp.js), in its order, so this
  // popover cannot document a mark the surface does not draw or omit one it
  // does. Third importer of the same definition; still one definition.
  'set:glyphs': () => popKicker('State vocabulary')
    + popBody('A switch that is off, a switch nobody ever set, and a switch that cannot apply here are '
      + 'three different facts. Collapsing them into one grey control would be a lie, so this surface '
      + 'spends six shapes on them.')
    + popList(GLYPH_KEYS.map((k) => ({ glyph: GLYPH_MARKS[k][1], text: GLYPH_MARKS[k][2] })))
    + popMeta('Six shapes, six meanings. No shape is reused, and nothing on this surface is '
      + 'distinguished by colour alone — the rail badges draw from this same set.'),

  // ── the section freshness stamp ─────────────────────────────────────────
  'set:freshness': () => popKicker('Freshness')
    + popBody('A section stamp names the OLDEST contributing source and its capture date, not the newest.')
    + popMeta('A group is only as fresh as its stalest member. Reading it the other way lets one fresh '
      + 'account speak for eleven quiet ones. A source with no parseable capture date is not eligible '
      + 'to be the oldest — it is counted in the group instead, and named separately.'),

  // ── the per-row provenance line ─────────────────────────────────────────
  'set:prov': () => popKicker('Row provenance')
    + popBody('The small line under a row names the read model, IPC channel or repo file that row is '
      + 'actually backed by.')
    + popMeta('A row with no provenance line is a row whose value is stored locally on this device and '
      + 'crosses nothing. It is not a row whose source is unknown.'),

  // ── the panel source note ───────────────────────────────────────────────
  'set:src': () => popKicker('Panel source')
    + popBody('Every panel cites the real files its facts came from.')
    + popMeta('It is the audit spine of this screen: if a claim on this surface cannot be traced to a '
      + 'file in this repository, it does not belong on this surface.'),
};

registerPopKeys(ENTRIES);

export { ENTRIES as SETTINGS_POP_ENTRIES };
