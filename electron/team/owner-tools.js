'use strict';

// PLAN-TEAM-SYNC §5.3b (server first): what team/bundle-run needs from the
// owner tools that change several partitions (merge artists, move an account,
// move pitches, the Undo of a merge or move).
//
//   copyFiles(dir)  the files those tools read and write (accounts.json,
//                   tombstones.json, the artist-tool intent marker), copied
//                   into the bundle's private working folder; the tool run on
//                   the working copy reads and writes these copies only
//                   (team/tool-sandbox), never the live files.
//   REPLAY          the tools by the id their bundle journals, so a bundle the
//                   server accepted while this Mac was off or offline runs the
//                   same tool (same arguments, same pinned time and token) on
//                   the live data after a restart.

const fs = require('fs');
const path = require('path');

function copyFiles(dir) {
  const { accountsPath, tombstonesPath } = require('../store/shared/paths');
  const { ARTIST_TOOL_INTENT_PATH } = require('../store/accounts-store');
  for (const f of [accountsPath, tombstonesPath, ARTIST_TOOL_INTENT_PATH]) {
    if (fs.existsSync(f)) fs.copyFileSync(f, path.join(dir, path.basename(f)));
  }
}

const REPLAY = Object.freeze({
  merge: (a) => require('../v2/write-models/artist-merge').mergeArtists(a),
  move: (a) => require('../v2/write-models/artist-merge').moveAccount(a),
  undo: (a) => require('../v2/write-models/artist-merge').undoArtistTool(a),
  pitch_move: (a) => require('../v2/write-models/data-fixes').reassignPitchRows(a),
});

module.exports = { copyFiles, REPLAY };
