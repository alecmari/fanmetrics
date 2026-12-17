// tools/validate/run-all.js
//
// Top-level live-platform validation driver. Imports each per-bug validator
// and executes them in order, accumulating evidence under
// tools/validate/evidence/<iso-utc>/<platform>/.
//
// Per goal section 14, three consecutive green runs of this driver close the
// reliability goal. Each per-bug entry is added as the corresponding fix
// lands — empty validators are not "passing", they are explicitly skipped
// and surface in the summary so the validator never silently regresses.

'use strict';

const fs = require('fs');
const path = require('path');

const VALIDATORS = [
  { id: '6.1', label: 'TikTok followers exact-source', module: './tiktok' },
  { id: '6.2', label: 'TikTok pinned drop',           module: './tiktok-pinned' },
  { id: '6.3', label: 'Instagram pinned drop',        module: './instagram-pinned' },
  { id: '6.4', label: 'UI scroll preservation',       module: './ui-scroll' },
  { id: '6.5', label: 'Facebook Graph followers',     module: './facebook' },
  { id: '6.6', label: 'Google Sheets sync',           module: './sheets' },
];

async function main() {
  if (VALIDATORS.length === 0) {
    // eslint-disable-next-line no-console
    console.log('[validate/run-all] no validators registered yet — open ' +
      'tools/validate/run-all.js to enable as each bug fix lands.');
    return;
  }
  const results = [];
  for (const v of VALIDATORS) {
    // eslint-disable-next-line global-require
    const mod = require(v.module);
    if (typeof mod.runCycle !== 'function') {
      results.push({ id: v.id, label: v.label, skipped: 'no runCycle export' });
      continue;
    }
    try {
      const summary = await mod.runCycle(3);
      results.push({ id: v.id, label: v.label, pass: !!summary.cyclePass, summary });
    } catch (err) {
      results.push({ id: v.id, label: v.label, pass: false, error: err.message });
    }
  }
  const outDir = path.join(__dirname, 'evidence',
    new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'run-all-summary.json'),
    JSON.stringify(results, null, 2));
  const allPass = results.every((r) => r.pass);
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ allPass, results, evidenceDir: outDir }, null, 2));
  process.exit(allPass ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[validate/run-all]', err && err.stack ? err.stack : err);
    process.exit(2);
  });
}
