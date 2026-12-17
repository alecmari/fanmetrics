'use strict';
// Live render gate for the two NEW integrated surfaces (Phase E). Launches the
// real app against a pre-seeded userData dir, drills into the Pandora release to
// assert the "Source breakdown" card, and opens Playlisting to assert the unified
// "Pitching by platform" section. Reports console/page errors. Screenshots to
// tests/__shots__/. Usage: node scripts/smoke-integration-surfaces.cjs <userDataDir>
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const dir = process.argv[2];
if (!dir) { console.error('need <userDataDir>'); process.exit(2); }
const shotDir = path.join(__dirname, '..', 'tests', '__shots__');
fs.mkdirSync(shotDir, { recursive: true });

(async () => {
  const errors = [];
  let app;
  try {
    app = await electron.launch({ args: [path.join(__dirname, '..')], env: { ...process.env, SA_USER_DATA_DIR: dir }, timeout: 45000 });
  } catch (e) { console.log('LAUNCH_FAILED:', e.message); process.exit(2); }
  const page = await app.firstWindow({ timeout: 30000 });
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(2500);

  const nav = async (route) => {
    await page.evaluate((r) => { const b = document.querySelector(`[data-action="route"][data-route="${r}"]`); if (b) b.click(); }, route);
    await page.waitForTimeout(1800);
  };
  const has = async (sel) => page.evaluate((s) => !!document.querySelector(s), sel);
  const textHas = async (t) => page.evaluate((s) => document.body.innerText.includes(s), t);

  const results = [];

  // ── Discography → first release → Pandora Source breakdown card ──
  await nav('discography');
  const activeArtist = await page.evaluate(() => localStorage.getItem('sa_active_artist_id') || localStorage.getItem('sa_activeArtist') || '(unknown)');
  const relRow = await has('[data-action="open-release"]');
  results.push(['discography lists a release row', relRow]);
  if (relRow) {
    await page.evaluate(() => document.querySelector('[data-action="open-release"]').click());
    await page.waitForTimeout(2000);
    const onDetail = (await page.evaluate(() => localStorage.getItem('sa_route'))) === 'release-detail' || await has('.back-link');
    results.push(['release-detail opened', onDetail]);
    results.push(['Pandora "Source breakdown" card present', await textHas('Source breakdown')]);
    results.push(['category label "Algorithmic" rendered', await textHas('Algorithmic')]);
    results.push(['named source "Setting Sail" rendered', await textHas('Setting Sail')]);
    await page.screenshot({ path: path.join(shotDir, 'integration-release-detail-pandora.png'), fullPage: true });
  }

  // ── Playlisting → unified Pitching-by-platform ──
  await nav('playlisting');
  // DOM-level check: the section title uses CSS text-transform:uppercase, so an
  // innerText match would be case-folded — assert the class instead.
  results.push(['playlisting "Pitching by platform" section present', await has('.pl-platform-breakdown')]);
  results.push(['Daily Playlists card present', await textHas('Daily Playlists')]);
  results.push(['captured-vs-true reconciliation "Captured 5 of 176"', await textHas('Captured 5 of 176')]);
  results.push(['Groover response-feed "3 of 12 responses loaded"', await textHas('3 of 12 responses loaded')]);
  await page.screenshot({ path: path.join(shotDir, 'integration-playlisting-breakdown.png'), fullPage: true });

  console.log('\nACTIVE_ARTIST:', activeArtist);
  console.log('CONSOLE_ERRORS:', errors.length);
  for (const e of errors.slice(0, 20)) console.log('  ' + e);
  console.log('\nASSERTIONS:');
  let allOk = true;
  for (const [label, ok] of results) { console.log(`  [${ok ? 'OK ' : 'FAIL'}] ${label}`); if (!ok) allOk = false; }

  await app.close().catch(() => {});
  console.log('\nINTEGRATION_SMOKE_DONE');
  process.exit(allOk && errors.length === 0 ? 0 : 1);
})();
