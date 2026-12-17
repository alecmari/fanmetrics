'use strict';

// Shaper registry for the in-app Capture Window (release 3.6).
// One shaper per platform; see ./<platform>.js. Pure CJS — no Electron.

const spotify = require('./spotify');
const apple = require('./apple');
const amazon = require('./amazon');
const pandora = require('./pandora');
const groover = require('./groover');
const submithub = require('./submithub');
const dailyplaylists = require('./dailyplaylists');

const SHAPERS = Object.freeze({
  spotify,
  apple,
  amazon,
  pandora,
  groover,
  submithub,
  dailyplaylists,
});

/**
 * @param {string} platformKey
 * @returns {object|null}
 */
function getShaper(platformKey) {
  return SHAPERS[String(platformKey || '').toLowerCase()] || null;
}

module.exports = { SHAPERS, getShaper };
