'use strict';

const { mirrorAccountsData } = require('../write-models/accounts');

/**
 * Import accounts from a parsed accounts.json data object.
 * idempotent via ON CONFLICT upserts in mirrorAccountsData.
 */
function importAccounts(data) {
  if (!data || !Array.isArray(data.accounts)) return { count: 0 };
  mirrorAccountsData(data);
  return { count: data.accounts.length };
}

module.exports = { importAccounts };
