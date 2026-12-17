// screens/today/widgets/unsupported-widget.js — U-25 · Social / pins batch.
// THE MIGRATION CARD, and the one template in this batch that is FULLY LIVE
// tonight.
//
// DAWN-CHECK NOTE: `grep -l PLACEHOLDER widgets/*.js` still names this file. The
// hit is inside the ARTIFACT'S OWN VERBATIM NOTE COPY ("THIS CARD IS A
// PLACEHOLDER, NOT A WIDGET"), which is user-facing text and may not be reworded
// to satisfy a grep. It is not a parked template.
//
// PORTED FROM TODAY-REFINED.html:4440-4465 (`WIDGETS['unsupported-widget']`).
//
// ── WHY IT NEEDS NO READ MODEL ─────────────────────────────────────────────
//
// Every value on this card comes from THE INSTANCE'S OWN STORED CFG — `{ was,
// wasSize, warn }`, written by W7's two resolution paths (`migrateLegacyBoard`
// and `boardStateFor`) at the moment they met a template id this build does not
// have. There is no reading to miss and no seam to park: this template is the
// board's own record of a migration, so it is complete the day the board is.
//
// ── WHAT IT IS FOR, IN ONE SENTENCE ────────────────────────────────────────
//
// A board saved before this build can name a template this build does not have,
// and the honest answer is to KEEP THE INSTANCE EXACTLY WHERE IT WAS — never
// delete it, never quietly swap in a different widget. Substituting one would
// have shown a different widget under a position the owner chose; deleting it
// would have thrown away part of their arrangement without telling them. It
// holds its position and its stored size, states what it was, and carries the
// migration warning in its ⓘ.
//
// `hidden: true` keeps it out of the tray, the category list and the "N
// templates, M addable" counts: it is not a widget you can choose.
// `keepCfg: true` stops `normalizeCfg` from erasing `{ was, wasSize, warn }`,
// which is the one thing this template exists to preserve.
// `multi: true` because a migrated board may legitimately hold several unknown
// templates.
//
// THE STAMP IS THE POINT OF THIS FILE'S ONE UNUSUAL FIELD. `stamp: ''` with
// `stampText: 'migrated · not a capture'`: no capture stands behind this card, so
// printing `as of <date>` would claim a provenance it does not have. It states
// what it is instead.
//
// ALL FOUR SIZES. A migrated instance carries whatever size the earlier board
// gave it, and this template must be able to draw at that size or the migration
// would resize the owner's arrangement — which is the same class of quiet damage
// as deleting it.
//
// No DOM, no `await`, no `window.api`, no wall clock, no inline `on*`.

// EVERY VALUE ON THIS CARD IS UNTRUSTED: `was`, `wasSize` and `warn` were
// written by an EARLIER BUILD and read back off disk. Nothing here interpolates
// one into markup directly — `noData` escapes its two strings through `pr()`,
// and `title`/`note` are plain text the board escapes at `wheadHTML`. That is
// why this file emits no markup of its own and imports no escaper.
import { registerWidget } from '../board.js';
import { noData } from '../../../components/absence.js';

/** The template id the earlier board named. Never blank on a face. */
function wasOf(cfg) {
  const w = cfg && cfg.was;
  return (typeof w === 'string' && w) ? w : 'unknown';
}

registerWidget('unsupported-widget', {
  multi: true,
  hidden: true,
  keepCfg: true,

  title(cfg) {
    return 'Unsupported widget' + ((cfg && cfg.was) ? ': ' + wasOf(cfg) : '');
  },
  tray: 'Unsupported widget',

  kicker: 'kept from an earlier board · no template in this build',

  stamp: '',
  stampText: 'migrated · not a capture',

  note(cfg) {
    return 'THIS CARD IS A PLACEHOLDER, NOT A WIDGET. A board saved by an earlier build named the '
      + 'template “' + wasOf(cfg) + '”, and this build has no such template. The instance was KEPT '
      + 'rather than deleted, and no other template was put in its place: substituting one would '
      + 'have shown a different widget under a position you chose, and deleting it would have '
      + 'thrown away part of your arrangement without telling you. '
      + ((cfg && cfg.wasSize) ? 'Its stored size was ' + cfg.wasSize + '. ' : '')
      + ((cfg && cfg.warn) ? cfg.warn + ' ' : '')
      + 'Remove it when you no longer want the slot held.';
  },

  cat: 'Team',
  desc: 'A widget kept from an earlier saved board whose template this build does not have.',

  sizes: ['2x1', '1x1', '2x2', 'row'],

  /* B12 BUDGET — unsupported-widget. There is no list, no figure and no
     truncation here, so there is no per-size item table and no `+N` affordance:
     the body is the typed block itself, which is already budgeted by size (at
     the one-row sizes it prints its STATEMENT alone and the explanation is read
     from the stamp's ⓘ directly above it). */
  render(cfg, item) {
    return noData(
      '“' + wasOf(cfg) + '” is not a widget in this build.',
      'The card was kept exactly where you left it rather than being deleted or quietly replaced by '
      + 'a different widget. Its ⓘ carries the migration warning.',
      { size: item && item.size },
    );
  },
});
