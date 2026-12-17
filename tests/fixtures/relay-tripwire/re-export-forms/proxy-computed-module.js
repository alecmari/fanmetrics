'use strict';

// Fixture: a NESTED COMPUTED MODULE TARGET — `module[k].mint = p.mint` with a
// const string key (S2-P4-F1, round-4 review of the r1 candidate). The left-hand
// side is a member chain rooted at `module` whose FIRST segment is `module[k]`:
// not statically known, so it may well be `module.exports`. The r1 predicate
// answered per spelling — not `module.exports`, not rooted at `exports` — and
// returned false, which made the walker return BEFORE the escape-by-default
// region: a SILENT SKIP of exactly the class R3-2 closed for the direct forms.
//
// It must now be treated as potentially writing the export surface, so it lands
// on a visible finding rather than vanishing. Parse-only — never required or
// executed.

const p = require('./provider');
const k = 'exports';

module[k].mint = p.mint;
