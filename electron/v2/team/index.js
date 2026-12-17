'use strict';

// The CLOUD team lifecycle (FU-SY-8) — one entry point, mirroring
// electron/identity/index.js.
//
// Everything under this directory is gated behind the `inappSyncEnabled` master
// switch at the IPC chokepoint (electron/ipc-handlers.js's team-cloud `run`
// wrapper) and behind `_getTeamOrchestrator`'s own structural refusal, so a
// switched-off Mac never loads a single module in here.

const { createTeamOrchestrator, INVITABLE_ROLES, MIN_TTL_HOURS, MAX_TTL_HOURS, DEFAULT_TTL_HOURS } = require('./orchestrator');
const { TEAM_ERROR_CODES, TeamError, teamError, classifyTeamRefusal, teamRefusalMessage } = require('./errors');

module.exports = {
  createTeamOrchestrator,
  INVITABLE_ROLES,
  MIN_TTL_HOURS,
  MAX_TTL_HOURS,
  DEFAULT_TTL_HOURS,
  TEAM_ERROR_CODES,
  TeamError,
  teamError,
  classifyTeamRefusal,
  teamRefusalMessage,
};
