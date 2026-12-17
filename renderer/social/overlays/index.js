// overlays/index.js — the overlay-registration barrel.
//
// Importing this module (once, at boot from app.js, alongside screens/index.js)
// runs each overlay module's registerActions() side effect, populating the
// central action registry before the first render. The central dispatcher
// consults the registry FIRST, so these registered handlers OVERRIDE the legacy
// app.js import-* switch branches (recorded for retirement in integrationNeeds).
//
// Overlays differ from screens: they are NOT routes. app.js renders them into
// its overlay slot off state (e.g. state.importState.open) — see
// integrationNeeds for the renderImportModal call site.
//
// Side-effect import only — this barrel re-exports the render fn so app.js can
// import it from one place.
import { registerActions } from '../core/events.js';
import { actions, renderImportModal } from './import-csv.js';
import { actions as whatsNewActions, renderWhatsNewModal } from './whats-new.js';
import { actions as helpActions, renderHelpSheet, openHelp, closeHelp } from './help.js';
import {
  actions as customizerActions, renderCustomizerSheet, openCustomizer, closeCustomizer,
} from './customizer.js';
// 1.7 U9: the drop overlay + drop sheet installs itself (document listeners and
// a body-level host); its sheet actions join the registry here.
import { actions as dropActions } from './drop/index.js';

registerActions(actions);
registerActions(whatsNewActions);
registerActions(helpActions);
registerActions(customizerActions);
registerActions(dropActions);

export {
  renderImportModal, renderWhatsNewModal, renderHelpSheet, openHelp, closeHelp,
  renderCustomizerSheet, openCustomizer, closeCustomizer,
};
