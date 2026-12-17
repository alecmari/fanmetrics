'use strict';

// Barrel export — the rest of the main process imports the service through
// require('./creative-analysis'). Provider + constants are also re-exported
// for tests and potential future providers.

module.exports = {
  service: require('./service'),
  constants: require('./constants'),
  localLabProvider: require('./local-lab-provider'),
  modelInstall: require('./model-install'),
};
