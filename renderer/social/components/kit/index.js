// components/kit/index.js — the kit's barrel and its list (1.9 Plan B, Task 6).
//
// KIT: the drawn kit items in K order (K1 … K21), one frozen
// { id, k, title, module, cols? } per item. `cols` is optional: 1 or 2 gives
// the item's specimens one or two wide columns on the kit page (for specimens
// wider than a cell, such as a row of buttons or a table); without it the page
// uses its auto-fill grid. Any other value throws when the page renders. `k` is the item's K number, so the order
// can be checked; the kit page (K20, screens/kit/) draws KIT in array order
// and sorts nothing, and is not an entry of itself. A later kit task adds its
// module here — the import, its `export *` line and its entry at its K place —
// and the page shows it with no change to the page.
//
// Every kit render function is also re-exported by name, so a consumer writes
// `import * as kit from '…/components/kit/index.js'` and calls `kit.card(…)`
// (Plan C's capture panel loads the kit this way). Note: each module also
// exports STATES and SPECIMENS; once two modules are re-exported with
// `export *` those two names collide and are left out of the barrel on purpose
// — reach them through KIT[i].module.
//
// roll.js (Task 14) is the rolling number the stat (K13) draws with; it is
// re-exported for rollMarkup(), rollTo() and gapMark() and is not an entry.
//
// liveliness.js (Task 5 data, Task 9 control) is re-exported for its
// livelinessControl() and stop helpers; it is not a KIT entry (the K8 slider
// specimen shows its five stops).
//
// Pure kit module: imports only from components/kit/.

import * as ageModule from './age.js';
import * as bannerModule from './banner.js';
import * as buttonModule from './button.js';
import * as capsuleModule from './capsule.js';
import * as emptyModule from './empty.js';
import * as fieldModule from './field.js';
import * as filterFieldModule from './filter-field.js';
import * as menuModule from './menu.js';
import * as progressModule from './progress.js';
import * as segmentedModule from './segmented.js';
import * as sheetModule from './sheet.js';
import * as sourceCardModule from './source-card.js';
import * as statModule from './stat.js';
import * as syncDotModule from './sync-dot.js';
import * as tableModule from './table.js';
import * as tileModule from './tile.js';
import * as toastModule from './toast.js';
import * as tokenModule from './token.js';
import * as tooltipModule from './tooltip.js';
import * as trayModule from './tray.js';

export * from './age.js';
export * from './banner.js';
export * from './button.js';
export * from './capsule.js';
export * from './empty.js';
export * from './field.js';
export * from './filter-field.js';
export * from './liveliness.js';
export * from './menu.js';
export * from './progress.js';
export * from './roll.js';
export * from './segmented.js';
export * from './sheet.js';
export * from './source-card.js';
export * from './stat.js';
export * from './sync-dot.js';
export * from './table.js';
export * from './tile.js';
export * from './toast.js';
export * from './token.js';
export * from './tooltip.js';
export * from './tray.js';

export const KIT = Object.freeze([
  Object.freeze({ id: 'button', k: 1, title: 'Button and icon button', module: buttonModule, cols: 2 }), // K1
  Object.freeze({ id: 'segmented', k: 2, title: 'Segmented pill', module: segmentedModule, cols: 2 }), // K2
  Object.freeze({ id: 'token', k: 3, title: 'Chip and token', module: tokenModule }), // K3
  Object.freeze({ id: 'filter-field', k: 4, title: 'Filter field', module: filterFieldModule, cols: 2 }), // K4
  Object.freeze({ id: 'menu', k: 5, title: 'Menu and combobox', module: menuModule, cols: 2 }), // K5
  Object.freeze({ id: 'source-card', k: 6, title: 'Popover and source card', module: sourceCardModule, cols: 2 }), // K6
  Object.freeze({ id: 'tooltip', k: 7, title: 'Tooltip', module: tooltipModule }), // K7
  Object.freeze({ id: 'field', k: 8, title: 'Field, toggle, slider and tick row', module: fieldModule, cols: 2 }), // K8
  Object.freeze({ id: 'progress', k: 9, title: 'Ring, step tracker and bar', module: progressModule }), // K9
  Object.freeze({ id: 'toast', k: 10, title: 'Toast', module: toastModule, cols: 2 }), // K10
  Object.freeze({ id: 'sheet', k: 11, title: 'Sheet and modal', module: sheetModule, cols: 1 }), // K11
  Object.freeze({ id: 'table', k: 12, title: 'Table', module: tableModule, cols: 2 }), // K12
  Object.freeze({ id: 'stat', k: 13, title: 'Stat and rolling number', module: statModule }), // K13
  Object.freeze({ id: 'age', k: 14, title: 'Age meter and data-through chip', module: ageModule }), // K14
  Object.freeze({ id: 'tile', k: 15, title: 'Platform tile, avatar and cover', module: tileModule, cols: 2 }), // K15
  Object.freeze({ id: 'tray', k: 16, title: 'Tray and card', module: trayModule }), // K16
  Object.freeze({ id: 'empty', k: 17, title: 'Empty state and skeleton', module: emptyModule, cols: 2 }), // K17
  Object.freeze({ id: 'sync-dot', k: 18, title: 'Sync dot', module: syncDotModule }), // K18
  Object.freeze({ id: 'banner', k: 19, title: 'Banner and date block', module: bannerModule, cols: 2 }), // K19
  Object.freeze({ id: 'capsule', k: 21, title: 'Live capsule', module: capsuleModule, cols: 2 }), // K21
]);
