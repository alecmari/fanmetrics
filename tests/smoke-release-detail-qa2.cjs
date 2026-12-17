'use strict';
// QA smoke v2 — uses the proper Settings→Appearance nav to toggle themes.
// Reports chart DOM state, weekly history, footnote, headline delta.

const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const SHOT_DIR = path.join(__dirname, '__shots__');
// Not run by `npm test` (not a *.test.js file) — run manually. Defaults under
// the repo's own git-excluded .sa-work/ so the path survives a reboot instead
// of vanishing with /private/tmp; override with SMOKE_USER_DATA_DIR.
const DATA_DIR = process.env.SMOKE_USER_DATA_DIR ||
  path.join(__dirname, '..', '.sa-work', 'smoke-data');

async function navTo(page, route) {
  const ok = await page.evaluate((r) => {
    const btn = document.querySelector(`[data-action="route"][data-route="${r}"]`);
    if (btn) { btn.click(); return true; }
    return false;
  }, route);
  if (!ok) console.log(`navTo(${route}): no nav button`);
  await page.waitForTimeout(2000);
}

async function setTheme(page, mode) {
  const prev = await page.evaluate(() => localStorage.getItem('sa_route') || 'discography');
  
  // Go to settings
  await page.evaluate(() => {
    document.querySelector('[data-action="route"][data-route="settings"]')?.click();
  });
  await page.waitForTimeout(800);
  
  // Click Appearance sub-nav
  await page.evaluate(() => {
    document.querySelector('[data-action="settings-section"][data-section="appearance"]')?.click();
  });
  await page.waitForTimeout(400);
  
  // Click the theme card
  const clicked = await page.evaluate((m) => {
    const btn = document.querySelector(`[data-action="appearance-set-mode"][data-mode="${m}"]`);
    if (btn) { btn.click(); return true; }
    return false;
  }, mode);
  
  if (!clicked) {
    console.log(`setTheme(${mode}): card not found, using CSS-only fallback`);
    // Force CSS variables via the applyTheme path
    await page.evaluate((m) => {
      // The app exports applyTheme but it's an ES module — try the state handler
      // Fallback: set dataset.mode and CSS custom props for the two key vars
      document.documentElement.dataset.mode = m;
      // Try to read and dispatch 
      const evt = new CustomEvent('sa-theme-set', { detail: { mode: m } });
      document.dispatchEvent(evt);
    }, mode);
  }
  await page.waitForTimeout(600);
  
  const applied = await page.evaluate(() => document.documentElement.dataset.mode);
  console.log(`setTheme(${mode}): applied mode="${applied}"`);
  
  // Navigate back
  if (prev !== 'settings') {
    await page.evaluate((r) => {
      document.querySelector(`[data-action="route"][data-route="${r}"]`)?.click();
    }, prev);
    await page.waitForTimeout(1500);
  }
  return applied;
}

async function inspectChart(page) {
  return page.evaluate(() => {
    const svg = document.querySelector('svg.trend-combined');
    if (!svg) {
      const empty = document.querySelector('.chart-empty');
      return { found: false, emptyFound: !!empty, emptyText: empty?.textContent?.trim().slice(0, 100) };
    }
    const paths = Array.from(svg.querySelectorAll('path'));
    const dashedPaths = paths.filter(p => p.getAttribute('stroke-dasharray'));
    const solidPaths = paths.filter(p => !p.getAttribute('stroke-dasharray') && (p.getAttribute('d') || '').length > 10);
    const circles = svg.querySelectorAll('circle.chart-hit');
    const nanPaths = paths.filter(p => (p.getAttribute('d') || '').includes('NaN'));
    return {
      found: true,
      viewBox: svg.getAttribute('viewBox'),
      pathCount: paths.length,
      solidCount: solidPaths.length,
      dashedCount: dashedPaths.length,
      markerCircleCount: circles.length,
      nanCount: nanPaths.length,
      dashedDasharray: dashedPaths[0]?.getAttribute('stroke-dasharray'),
    };
  });
}

async function inspectHist(page) {
  return page.evaluate(() => {
    // The weekly history uses div rows, not tr
    const hist = document.querySelector('.hist-table');
    if (!hist) {
      // Try broader search
      const anyHist = document.querySelector('[class*="hist"]');
      return { found: false, anyHistFound: !!anyHist, anyHistClass: anyHist?.className };
    }
    const rows = hist.querySelectorAll('.hist-row, [class*="hist-row"]');
    const divRows = hist.querySelectorAll('div[class]');
    const staleTags = hist.querySelectorAll('.hist-stale-tag');
    const deltaEl = hist.querySelectorAll('.hist-delta, [class*="delta"]');
    const sample = hist.textContent.replace(/\s+/g, ' ').trim().slice(0, 400);
    return {
      found: true,
      divRowCount: divRows.length,
      histRowCount: rows.length,
      staleTagCount: staleTags.length,
      deltaCount: deltaEl.length,
      textSample: sample,
    };
  });
}

async function inspectFootnote(page) {
  return page.evaluate(() => {
    const note = document.querySelector('.rel-chart-note');
    return { found: !!note, text: note?.textContent?.trim() };
  });
}

async function inspectHeadlineDelta(page) {
  return page.evaluate(() => {
    const allText = document.body.innerText;
    const sinceMatch = allText.match(/since [A-Z][a-z]+ \d+/g) || [];
    const overDays = allText.match(/over \d+ days/g) || [];
    const thisWeek = (allText.match(/\bthis week\b/g) || []).length;
    // Find headline kpi block
    const kpiEl = document.querySelector('.rel-kpi-value, .kpi-value, [class*="kpi"]');
    return {
      sinceMatches: sinceMatch,
      overDaysMatches: overDays,
      thisWeekCount: thisWeek,
      firstKpiText: kpiEl?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 120),
    };
  });
}

async function drillRelease(page) {
  await navTo(page, 'discography');
  const title = await page.evaluate(() => {
    const el = document.querySelector('[data-action="open-release"]');
    if (!el) return null;
    const t = el.textContent.trim().slice(0, 80);
    el.click();
    return t;
  });
  console.log('Drilled into:', title || 'NO_RELEASE');
  await page.waitForTimeout(3000);
  return title;
}

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  
  const errors = [];
  
  let app;
  try {
    app = await electron.launch({
      args: [path.join(__dirname, '..')],
      env: { ...process.env, SA_USER_DATA_DIR: DATA_DIR },
      timeout: 45000,
    });
  } catch (e) {
    console.log('LAUNCH_FAILED:', e.message);
    process.exit(2);
  }

  const page = await app.firstWindow({ timeout: 30000 });
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(2500);

  // ─── LIGHT ───────────────────────────────────────────────────────────────────
  console.log('\n── LIGHT THEME ─────────────────────────────────');
  const appliedLight = await setTheme(page, 'light');
  
  await drillRelease(page);

  const themeMode = await page.evaluate(() => document.documentElement.dataset.mode);
  console.log('Confirmed theme mode on page:', themeMode);

  await page.screenshot({ path: path.join(SHOT_DIR, 'qa2-release-detail-light.png'), fullPage: false });
  console.log('SHOT: qa2-release-detail-light saved');
  
  await page.evaluate(() => window.scrollTo(0, 600));
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa2-release-detail-light-mid.png'), fullPage: false });
  console.log('SHOT: qa2-release-detail-light-mid saved');

  const chartLight = await inspectChart(page);
  console.log('CHART_LIGHT:', JSON.stringify(chartLight, null, 2));
  const histLight = await inspectHist(page);
  console.log('HIST_LIGHT:', JSON.stringify(histLight, null, 2));
  const footnoteLight = await inspectFootnote(page);
  console.log('FOOTNOTE_LIGHT:', JSON.stringify(footnoteLight, null, 2));
  const deltaLight = await inspectHeadlineDelta(page);
  console.log('DELTA_LIGHT:', JSON.stringify(deltaLight, null, 2));

  // ─── DARK ────────────────────────────────────────────────────────────────────
  console.log('\n── DARK THEME ──────────────────────────────────');
  const appliedDark = await setTheme(page, 'dark');
  
  // After setTheme we're back on discography — drill again
  await drillRelease(page);

  const themeModeDark = await page.evaluate(() => document.documentElement.dataset.mode);
  console.log('Confirmed theme mode on page:', themeModeDark);

  await page.screenshot({ path: path.join(SHOT_DIR, 'qa2-release-detail-dark.png'), fullPage: false });
  console.log('SHOT: qa2-release-detail-dark saved');
  
  await page.evaluate(() => window.scrollTo(0, 600));
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa2-release-detail-dark-mid.png'), fullPage: false });
  console.log('SHOT: qa2-release-detail-dark-mid saved');

  const chartDark = await inspectChart(page);
  console.log('CHART_DARK:', JSON.stringify(chartDark, null, 2));
  const histDark = await inspectHist(page);
  console.log('HIST_DARK:', JSON.stringify(histDark, null, 2));
  const footnoteDark = await inspectFootnote(page);
  console.log('FOOTNOTE_DARK:', JSON.stringify(footnoteDark, null, 2));
  const deltaDark = await inspectHeadlineDelta(page);
  console.log('DELTA_DARK:', JSON.stringify(deltaDark, null, 2));

  // ─── TRENDS — Light ──────────────────────────────────────────────────────────
  console.log('\n── TRENDS LIGHT ───────────────────────────────');
  const appliedLightT = await setTheme(page, 'light');
  await navTo(page, 'trends');
  await page.waitForTimeout(2000);
  
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa2-trends-light.png'), fullPage: false });
  console.log('SHOT: qa2-trends-light saved');

  const trendsLight = await page.evaluate(() => {
    const svg = document.querySelector('.trend-chart-svg svg.linechart');
    if (!svg) {
      const empty = document.querySelector('.chart-empty, .trend-chart-skeleton');
      return { found: false, emptyState: !!empty, text: empty?.textContent?.trim().slice(0, 100) };
    }
    const paths = Array.from(svg.querySelectorAll('path'));
    const nanPaths = paths.filter(p => (p.getAttribute('d') || '').includes('NaN'));
    const axLabels = svg.querySelectorAll('.chart-ax');
    return {
      found: true,
      viewBox: svg.getAttribute('viewBox'),
      pathCount: paths.length,
      nanCount: nanPaths.length,
      axLabelCount: axLabels.length,
    };
  });
  console.log('TRENDS_LIGHT:', JSON.stringify(trendsLight, null, 2));

  // ─── TRENDS — Dark ───────────────────────────────────────────────────────────
  console.log('\n── TRENDS DARK ─────────────────────────────────');
  const appliedDarkT = await setTheme(page, 'dark');
  await navTo(page, 'trends');
  await page.waitForTimeout(2000);
  
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa2-trends-dark.png'), fullPage: false });
  console.log('SHOT: qa2-trends-dark saved');

  const trendsDark = await page.evaluate(() => {
    const svg = document.querySelector('.trend-chart-svg svg.linechart');
    if (!svg) {
      const empty = document.querySelector('.chart-empty, .trend-chart-skeleton');
      return { found: false, emptyState: !!empty, text: empty?.textContent?.trim().slice(0, 100) };
    }
    const paths = Array.from(svg.querySelectorAll('path'));
    const nanPaths = paths.filter(p => (p.getAttribute('d') || '').includes('NaN'));
    const axLabels = svg.querySelectorAll('.chart-ax');
    return {
      found: true,
      viewBox: svg.getAttribute('viewBox'),
      pathCount: paths.length,
      nanCount: nanPaths.length,
      axLabelCount: axLabels.length,
    };
  });
  console.log('TRENDS_DARK:', JSON.stringify(trendsDark, null, 2));

  // ─── Summary ──────────────────────────────────────────────────────────────────
  console.log('\n══════════════════════════════════════════════════');
  console.log('CONSOLE_ERRORS:', errors.length);
  for (const e of errors) console.log('  ', e);
  console.log('RESULT:', errors.length === 0 ? 'PASS (0 errors)' : `FAIL (${errors.length} errors)`);

  await app.close().catch(() => {});
  process.exit(errors.length > 0 ? 1 : 0);
})();
