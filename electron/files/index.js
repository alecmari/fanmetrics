'use strict';

// The Files engine (PLAN-1.7 §4.2 / §11), one require for the IPC layer.
// 1.7 Files engine 2026-10-01. Backend only.

module.exports = {
  ...require('./intake'),
  ...require('./preview'),
  sniff: require('./sniff'),
  meta: require('./meta'),
  guess: require('./guess'),
  lifecycle: require('./lifecycle'),
};
