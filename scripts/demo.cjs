#!/usr/bin/env node
'use strict';

// npm run demo — open the app on made-up sample data.
//
// Builds a throwaway data folder (.demo-data/) with fictional artists using the
// same generator the test suite uses, then starts Electron pointed at it. Your
// real data folder is never touched. Pass a dataset name to pick another size:
//   npm run demo -- indie | mid | agency | edge | empty

const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dataset = process.argv[2] || 'mid';
const dir = path.join(root, '.demo-data', dataset);

fs.rmSync(dir, { recursive: true, force: true });
execFileSync(process.execPath, [path.join(root, 'tests/fixtures/fabricate-qa-datasets.cjs'), dataset, dir], {
  stdio: ['ignore', 'ignore', 'inherit'],
});
console.log(`Sample data (${dataset}) written to ${path.relative(root, dir)}`);

const electron = require('electron');
const child = spawn(electron, [root], {
  stdio: 'inherit',
  env: { ...process.env, SA_USER_DATA_DIR: dir, SA_DISABLE_UPDATES: '1' },
});
child.on('exit', (code) => process.exit(code ?? 0));
