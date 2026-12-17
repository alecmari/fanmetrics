'use strict';
// QA smoke test for release-detail forward-fill display honesty + trends chart regression.
// Zero console/page errors → PASS. Reports chart DOM state.

const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const SHOT_DIR = path.join(__dirname, '__shots__');
// Not run by `npm test` (not a *.test.js file) — run manually. Defaults under
// the repo's own git-excluded .sa-work/ so the path survives a reboot instead
// of vanishing with /private/tmp; override with SMOKE_USER_DATA_DIR.
const DATA_DIR = process.env.SMOKE_USER_DATA_DIR ||
  path.join(__dirname, '..', '.sa-work', 'smoke-data');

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
    if (m.type() === 'error') errors.push(`console.error [${m.location().url}:${m.location().lineNumber}]: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(2500);

  // ─── Helper: inspect the release-detail chart ────────────────────────────────
  async function inspectReleaseChart() {
    return page.evaluate(() => {
      // The release-detail SVG has class="linechart trend-combined"
      const svg = document.querySelector('svg.trend-combined, svg.linechart');
      if (!svg) {
        // Maybe it's still loading or empty state
        const empty = document.querySelector('.chart-empty, .rel-chart-empty');
        return { found: false, emptyFound: !!empty, emptyText: empty?.textContent?.trim().slice(0, 100) };
      }
      const paths = Array.from(svg.querySelectorAll('path'));
      const dashedPaths = paths.filter(p => p.getAttribute('stroke-dasharray'));
      const solidPaths = paths.filter(p => !p.getAttribute('stroke-dasharray') && (p.getAttribute('d') || '').length > 10);
      const circles = svg.querySelectorAll('circle');
      const nanPaths = paths.filter(p => (p.getAttribute('d') || '').includes('NaN'));
      const lines = svg.querySelectorAll('line');

      return {
        found: true,
        viewBox: svg.getAttribute('viewBox'),
        pathCount: paths.length,
        solidCount: solidPaths.length,
        dashedCount: dashedPaths.length,
        circleCount: circles.length,
        lineCount: lines.length,
        nanCount: nanPaths.length,
        dashedDasharray: dashedPaths[0]?.getAttribute('stroke-dasharray') || null,
      };
    });
  }

  // ─── Helper: inspect the weekly history card ─────────────────────────────────
  async function inspectHistCard() {
    return page.evaluate(() => {
      // .hist-table or any element with hist in class
      const hist = document.querySelector('.hist-table, .rel-hist, [class*="hist-"]');
      if (!hist) return { found: false };
      const rows = hist.querySelectorAll('tr');
      const staleTags = hist.querySelectorAll('.hist-stale-tag');
      // Delta chips: look for .hist-delta or elements with +/- numbers
      const deltaChips = hist.querySelectorAll('.hist-delta, [class*="hist-delta"]');
      const firstRow = rows[0]?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 160) || '';
      const secondRow = rows[1]?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 160) || '';
      const staleTexts = Array.from(staleTags).map(t => t.textContent.trim());
      return {
        found: true,
        rowCount: rows.length,
        staleTagCount: staleTags.length,
        deltaChipCount: deltaChips.length,
        firstRow,
        secondRow,
        staleTexts,
      };
    });
  }

  // ─── Helper: get headline delta text ─────────────────────────────────────────
  async function inspectHeadlineDelta() {
    return page.evaluate(() => {
      // The headline delta lives in the KPI / stat block
      const allText = document.body.innerText;
      const thisWeek = (allText.match(/this week/g) || []).length;
      const sinceMatch = allText.match(/since [A-Z][a-z]+ \d+/g) || [];
      const overDays = allText.match(/over \d+ days/g) || [];
      // Grab the full text of any headline stats
      const kpiEls = document.querySelectorAll('.rel-kpi, .kpi-stat, .rel-stat, .stat-kpi');
      const kpiTexts = Array.from(kpiEls).map(el => el.textContent.replace(/\s+/g, ' ').trim()).slice(0, 4);
      return { thisWeekCount: thisWeek, sinceMatches: sinceMatch, overDaysMatches: overDays, kpiTexts };
    });
  }

  // ─── Helper: inspect footnote ────────────────────────────────────────────────
  async function inspectFootnote() {
    return page.evaluate(() => {
      const note = document.querySelector('.rel-chart-note');
      return { found: !!note, text: note?.textContent?.trim() };
    });
  }

  // ─── LIGHT THEME ─────────────────────────────────────────────────────────────
  await page.evaluate(() => {
    try { localStorage.setItem('sa_theme', JSON.stringify({ mode: 'light' })); } catch (_) {}
    document.documentElement.dataset.mode = 'light';
  });
  await page.waitForTimeout(300);

  // Navigate to discography
  await page.evaluate(() => {
    document.querySelector('[data-action="route"][data-route="discography"]')?.click();
  });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa-rd-discography-light.png'), fullPage: false });
  console.log('SHOT: qa-rd-discography-light saved');

  // Drill into first release
  const releaseTitle = await page.evaluate(() => {
    const el = document.querySelector('[data-action="open-release"]');
    if (!el) return 'NO_RELEASE';
    const text = el.textContent.trim().slice(0, 80);
    el.click();
    return text;
  });
  console.log('Drilled into release:', releaseTitle);
  await page.waitForTimeout(3000);

  const route = await page.evaluate(() => localStorage.getItem('sa_route'));
  console.log('Route:', route);

  // Full-page screenshot (shows chart + history)
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa-rd-release-detail-light-full.png'), fullPage: true });
  console.log('SHOT: qa-rd-release-detail-light-full (fullPage) saved');
  
  // Viewport screenshot
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa-rd-release-detail-light.png'), fullPage: false });
  console.log('SHOT: qa-rd-release-detail-light (viewport) saved');

  const chartLight = await inspectReleaseChart();
  console.log('CHART_LIGHT:', JSON.stringify(chartLight, null, 2));

  const histLight = await inspectHistCard();
  console.log('HIST_LIGHT:', JSON.stringify(histLight, null, 2));

  const footnoteLight = await inspectFootnote();
  console.log('FOOTNOTE_LIGHT:', JSON.stringify(footnoteLight, null, 2));

  const deltaLight = await inspectHeadlineDelta();
  console.log('DELTA_LIGHT:', JSON.stringify(deltaLight, null, 2));

  // Scroll to show the weekly history section
  await page.evaluate(() => window.scrollTo(0, 800));
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa-rd-release-detail-light-scrolled.png'), fullPage: false });
  console.log('SHOT: qa-rd-release-detail-light-scrolled saved');

  // ─── DARK THEME ──────────────────────────────────────────────────────────────
  await page.evaluate(() => {
    try { localStorage.setItem('sa_theme', JSON.stringify({ mode: 'dark' })); } catch (_) {}
    document.documentElement.dataset.mode = 'dark';
  });
  await page.waitForTimeout(300);

  // Re-navigate discography and re-drill
  await page.evaluate(() => {
    document.querySelector('[data-action="route"][data-route="discography"]')?.click();
  });
  await page.waitForTimeout(2000);
  await page.evaluate(() => {
    document.querySelector('[data-action="open-release"]')?.click();
  });
  await page.waitForTimeout(3000);

  await page.screenshot({ path: path.join(SHOT_DIR, 'qa-rd-release-detail-dark-full.png'), fullPage: true });
  console.log('SHOT: qa-rd-release-detail-dark-full (fullPage) saved');
  
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa-rd-release-detail-dark.png'), fullPage: false });
  console.log('SHOT: qa-rd-release-detail-dark (viewport) saved');

  const chartDark = await inspectReleaseChart();
  console.log('CHART_DARK:', JSON.stringify(chartDark, null, 2));

  const histDark = await inspectHistCard();
  console.log('HIST_DARK:', JSON.stringify(histDark, null, 2));

  const footnoteDark = await inspectFootnote();
  console.log('FOOTNOTE_DARK:', JSON.stringify(footnoteDark, null, 2));

  const deltaDark = await inspectHeadlineDelta();
  console.log('DELTA_DARK:', JSON.stringify(deltaDark, null, 2));

  await page.evaluate(() => window.scrollTo(0, 800));
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa-rd-release-detail-dark-scrolled.png'), fullPage: false });
  console.log('SHOT: qa-rd-release-detail-dark-scrolled saved');

  // ─── TRENDS — Light ──────────────────────────────────────────────────────────
  await page.evaluate(() => {
    document.documentElement.dataset.mode = 'light';
    document.querySelector('[data-action="route"][data-route="trends"]')?.click();
  });
  await page.waitForTimeout(4000);
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa-rd-trends-light.png'), fullPage: false });
  console.log('SHOT: qa-rd-trends-light saved');

  const trendsSvgLight = await page.evaluate(() => {
    // Trends chart: svg.linechart inside .trend-chart-svg
    const wrap = document.querySelector('.trend-chart-svg');
    const svg = wrap ? wrap.querySelector('svg.linechart') : document.querySelector('.trend-chart-svg svg, svg.linechart');
    if (!svg) {
      const empty = document.querySelector('.chart-empty, .trend-chart-skeleton');
      return { found: false, emptyState: !!empty, emptyText: empty?.textContent?.trim().slice(0, 80) };
    }
    const paths = Array.from(svg.querySelectorAll('path'));
    const nanPaths = paths.filter(p => (p.getAttribute('d') || '').includes('NaN'));
    return {
      found: true,
      viewBox: svg.getAttribute('viewBox'),
      pathCount: paths.length,
      nanCount: nanPaths.length,
      hasAxisLabels: !!svg.querySelector('.chart-ax'),
    };
  });
  console.log('TRENDS_SVG_LIGHT:', JSON.stringify(trendsSvgLight, null, 2));

  // ─── TRENDS — Dark ───────────────────────────────────────────────────────────
  await page.evaluate(() => {
    document.documentElement.dataset.mode = 'dark';
    document.querySelector('[data-action="route"][data-route="trends"]')?.click();
  });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(SHOT_DIR, 'qa-rd-trends-dark.png'), fullPage: false });
  console.log('SHOT: qa-rd-trends-dark saved');

  const trendsSvgDark = await page.evaluate(() => {
    const wrap = document.querySelector('.trend-chart-svg');
    const svg = wrap ? wrap.querySelector('svg.linechart') : document.querySelector('.trend-chart-svg svg, svg.linechart');
    if (!svg) {
      const empty = document.querySelector('.chart-empty, .trend-chart-skeleton');
      return { found: false, emptyState: !!empty, emptyText: empty?.textContent?.trim().slice(0, 80) };
    }
    const paths = Array.from(svg.querySelectorAll('path'));
    const nanPaths = paths.filter(p => (p.getAttribute('d') || '').includes('NaN'));
    return {
      found: true,
      viewBox: svg.getAttribute('viewBox'),
      pathCount: paths.length,
      nanCount: nanPaths.length,
      hasAxisLabels: !!svg.querySelector('.chart-ax'),
    };
  });
  console.log('TRENDS_SVG_DARK:', JSON.stringify(trendsSvgDark, null, 2));

  // ─── Final summary ───────────────────────────────────────────────────────────
  console.log('');
  console.log('══════════════════════════════════════════════════════════');
  console.log('CONSOLE_ERRORS:', errors.length);
  for (const e of errors) console.log('  ', e);
  console.log('');
  console.log('RESULT:', errors.length === 0 ? 'PASS (0 errors)' : `FAIL (${errors.length} errors)`);

  await app.close().catch(() => {});
  process.exit(errors.length > 0 ? 1 : 0);
})();
