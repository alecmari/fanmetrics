'use strict';

// The in-app cloud identity tree (U1). One barrel so consumers name one path.
//
//   errors.js          the typed vocabulary, including the tokens migration 0006 raises
//   identity-store.js  the ('team','cloudIdentity') entry — identity only, never tokens
//   cloud-rpc.js       the PostgREST calls (raw fetch, redacted, typed refusals)
//   orchestrator.js    sign in → discover → bootstrap → enrol → designate → persist → migrate

const errors = require('./errors');
const identityStore = require('./identity-store');
const cloudRpc = require('./cloud-rpc');
const { createIdentityOrchestrator, DEFAULT_DEVICE_LABEL } = require('./orchestrator');

module.exports = {
  ...errors,
  identityStore,
  cloudRpc,
  createIdentityOrchestrator,
  DEFAULT_DEVICE_LABEL,
  IDENTITY_NAMESPACE: identityStore.IDENTITY_NAMESPACE,
  IDENTITY_ENTRY: identityStore.IDENTITY_ENTRY,
  IDENTITY_SCHEMA_VERSION: identityStore.IDENTITY_SCHEMA_VERSION,
};
