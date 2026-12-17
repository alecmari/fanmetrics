/*
 * Flat loader for the L01 token-ladder contract.
 *
 * package.json's `test` script globs `tests/*.test.js` only, so a spec that
 * lives under tests/renderer/tokens/ would never run. The assertions live in
 * tests/renderer/tokens/type-ladder-contract.js (the lane's declared home for
 * token tests) and this one-liner registers them into the gated suite.
 */
require('./renderer/tokens/type-ladder-contract.js');
