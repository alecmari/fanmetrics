'use strict';

// Single re-export point for platform helpers used by v2 modules.
// Do not inline platform.replace(/_\d+$/, '') — always use getBasePlatform.
const { getBasePlatform, validatePlatformKey, PLATFORMS } = require('../../../../src/shared/platforms');

module.exports = { getBasePlatform, validatePlatformKey, PLATFORMS };
