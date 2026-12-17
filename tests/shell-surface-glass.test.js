// Shell surface material contract: foreground chrome/overlays use one glass
// host each, while semantic inner nodes retain the scroll responsibility.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const R = (...parts) => path.join(ROOT, 'renderer', 'social', ...parts);
const read = (...parts) => fs.readFileSync(R(...parts), 'utf8');
const fresh = (parts) => import(`${pathToFileURL(R(...parts)).href}?surface-glass=${Date.now()}-${Math.random()}`);

test('shell subbar is one chrome host with its existing segment scroller above the material', async () => {
  const { renderShell } = await fresh(['layout', 'shell.js']);
  const html = renderShell({
    workspace: { artists: [], user: { name: 'A' } }, route: 'data', activeArtistId: null,
    bodyHtml: '', themeMode: 'light', theme: { mode: 'light' }, notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    subbar: { segments: [{ id: 'overview', label: 'Overview', active: true }] },
  });
  assert.match(html, /class="tb-subbar-wrap lg lg--chrome" data-glass>\s*<div class="lg__content">[\s\S]*class="tb-subbar-segs/);
  const css = read('styles', '02-shell-topbar.css');
  assert.match(css, /\.tb-subbar-wrap > \.lg__content \{[\s\S]*?height: 38px/);
  assert.match(css, /\.tb-subbar-segs \{[\s\S]*?overflow-x: auto/);
});

// 2026-09-25 optimize-16 w2b2 (u28): Meeting Mode is retired into Present. DESIGN-1.6 §2.1:
// the Present stage is NEVER glass — an opaque stage plane, no backdrop blur.
test('Present is an opaque stage — no glass, no backdrop blur (Meeting Mode retired)', async () => {
  const { renderStage } = await fresh(['screens', 'present', 'view.js']);
  const html = renderStage(null, { status: 'loading', theme: 'dark' }, {});
  assert.match(html, /class="pr-stage" data-pr-theme="dark"/);
  assert.ok(!/data-glass|\blg\b/.test(html));
  const css = read('styles', '30-present.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/backdrop-filter/.test(css));
  assert.match(css, /\.pr-stage \{[\s\S]*?background: var\(--pr-bg\)/);
});

test('Compare keeps fixed glass hosts fixed and delegates expanded scrolling inside the overlay', () => {
  const css = read('styles', '10-compare-tray.css');
  assert.match(css, /\.cpt-tray\.lg \{ position: fixed; \}/);
  assert.match(css, /\.cpt-expanded\.lg \{ position: fixed; \}/);
  assert.match(css, /\.cpt-expanded__scroll \{[\s\S]*?overflow-y: auto/);
});
