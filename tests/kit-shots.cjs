// tests/kit-shots.cjs — photograph the kit page (1.9 Plan B, Task 6; K20).
// A dev script, NOT a test: `npm test` runs tests/*.test.js and this file's
// name does not end in .test.js, so the glob never picks it up.
//
// Usage:
//   node tests/kit-shots.cjs                      every tray, plus the whole page
//   node tests/kit-shots.cjs --only button        one kit entry (its KIT id)
//   node tests/kit-shots.cjs --only live          the live row, "Try it" (Task 19L)
//   node tests/kit-shots.cjs --width 1024         window width (default 1280)
//   node tests/kit-shots.cjs --reduce-motion      emulate prefers-reduced-motion: reduce
//   node tests/kit-shots.cjs --out <dir>          write the PNGs to <dir> (default
//                                                 mockups/1.9/kit-shots/; a relative
//                                                 <dir> is read from the current folder)
//
// Boots the real app the way tests/smoke-electron.cjs does (Playwright
// _electron, an isolated userData profile through SA_USER_DATA_DIR, removed
// afterwards), sets localStorage sa_dev_screen = 'kit' and the theme, reloads,
// and saves to mockups/1.9/kit-shots/ (or the --out folder):
//   <id>-light.png, <id>-dark.png        one tray (its data-kit-id hook, or
//                                        data-kit-live for the live row, id live)
//   page-light.png, page-dark.png        the whole kit page (not with --only)
// A width other than 1280 adds -<width> to the name and --reduce-motion adds
// -reduced, so the committed 1280 pair is never overwritten by a check at
// another width. Exits 1 and prints the errors if the page logged a console
// error or threw; exits 2 if the app could not start or the entry is missing.
// Quit any running dev instance first if it shares the default profile.
//
// HOW IT SIZES THE PAGE (read this before changing it; Task 9 fix round 1).
// The window cannot grow past the screen, and Playwright's
// page.setViewportSize turns on viewport emulation at device scale 1 and
// leaves it on. So neither is used to make room. One mechanism serves both
// the trays and the whole page: CDP Emulation.setDeviceMetricsOverride with
// the window's own width, the height the shot needs and deviceScaleFactor 2
// (every committed shot is 2x), then Emulation.clearDeviceMetricsOverride.
// The kit page scrolls inside the app's own scroller, not the window: a
// tray is scrolled into view below the fixed topbar first.
//
// THE WHOLE PAGE IS TAKEN IN SLICES (gate fix, 2026-11-16). Growing the page
// to the scroller's full height left large blank bands: Chromium paints only
// near the visible area of a box that tall. So the page keeps the window's
// height (at 2x) and the scroller is walked one slice at a time: scroll, wait
// two frames and a beat for paint, take the viewport, keep only the rows not
// yet taken. Bars that stay put (the fixed topbar, sticky heads, anything
// fixed along the bottom) are measured once: the first slice keeps everything
// above the scroller's clear area, every later slice keeps only rows from the
// clear area, and the last slice keeps everything below it. The columns
// beside the scroller (the sidebar, the scrollbar) are drawn by the first
// slice; later rows show there what the first slice shows below them.
// Scrollbars are hidden while the slices are taken (an overlay thumb would
// otherwise show once per slice). Rows are counted
// in device pixels from the scroller's own scrollTop read back after each
// scroll, so a seam neither doubles nor drops a row. The slices are stitched
// into one PNG here (a small PNG reader and writer on node:zlib; the repo
// takes no image library).
'use strict';

const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'mockups', '1.9', 'kit-shots');
const PRIMARY_WIDTH = 1280;
const WINDOW_HEIGHT = 900;
const SHOT_SCALE = 2;
const USAGE = 'usage: node tests/kit-shots.cjs [--only <kit id>] [--width <px>] [--reduce-motion] [--out <dir>]';

function parseArgs(argv) {
  const opts = { only: null, width: PRIMARY_WIDTH, reduceMotion: false, out: OUT_DIR };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--only') opts.only = argv[++i];
    else if (a === '--width') opts.width = Number(argv[++i]);
    else if (a === '--reduce-motion') opts.reduceMotion = true;
    else if (a === '--out') {
      const dir = argv[++i];
      if (!dir || dir.startsWith('--')) { console.log(`--out needs a folder\n${USAGE}`); process.exit(2); }
      opts.out = path.resolve(process.cwd(), dir);
    }
    else if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
    else { console.log(`unknown option ${a}\n${USAGE}`); process.exit(2); }
  }
  if (opts.only !== null && !/^[\w-]+$/.test(String(opts.only))) { console.log(`--only needs a kit id\n${USAGE}`); process.exit(2); }
  if (!Number.isInteger(opts.width) || opts.width < 900) { console.log(`--width needs a whole number of px, 900 or more\n${USAGE}`); process.exit(2); }
  return opts;
}

function shotName(name, theme, opts) {
  const w = opts.width === PRIMARY_WIDTH ? '' : `-${opts.width}`;
  const r = opts.reduceMotion ? '-reduced' : '';
  return path.join(opts.out, `${name}-${theme}${w}${r}.png`);
}

// The renderer is sized by its BrowserWindow, not the Playwright viewport.
async function setWindowSize(app, page, width, height) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMaximized()) win.unmaximize();
      win.setSize(size.w, size.h);
    }
  }, { w: width, h: height });
  await page.waitForTimeout(500);
  return page.evaluate(() => window.innerWidth);
}

// Room for a shot: the window's width, `height` CSS px tall, at 2x.
async function growPage(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height: Math.max(WINDOW_HEIGHT, Math.ceil(height)), deviceScaleFactor: SHOT_SCALE, mobile: false,
  });
}

async function restorePage(cdp) {
  await cdp.send('Emulation.clearDeviceMetricsOverride');
}

// The box that scrolls the kit page (the nearest scrolling ancestor), or
// the document's scroller.
const SCROLLER_JS = `(() => {
  let el = document.querySelector('[data-kit-page]');
  for (; el && el !== document.body; el = el.parentElement) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el;
  }
  return document.scrollingElement || document.documentElement;
})()`;

// ── PNG: just enough to stitch Chromium's screenshots ──────────────────────
// Reads 8-bit, non-interlaced greyscale, RGB, grey+alpha or RGBA PNGs into
// RGBA rows; writes RGBA rows back out as one PNG.
const zlib = require('zlib');

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function pngRead(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('not a PNG');
  let off = 8; let w = 0; let h = 0; let depth = 0; let type = 0; let interlace = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const kind = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (kind === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      depth = data[8]; type = data[9]; interlace = data[12];
    } else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    off += 12 + len;
  }
  const chans = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (depth !== 8 || !chans || interlace) throw new Error(`PNG kind not handled (depth ${depth}, colour type ${type}, interlace ${interlace})`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = chans; const stride = w * bpp;
  const rows = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? line[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let add = 0;
      if (f === 1) add = a;
      else if (f === 2) add = b;
      else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c); }
      line[x] = (line[x] + add) & 255;
    }
    prev = line;
    if (chans === 4) { rows.push(line); continue; }
    const rgba = Buffer.alloc(w * 4);
    for (let x = 0; x < w; x += 1) {
      const s = x * chans; const d = x * 4;
      if (chans === 3) { rgba[d] = line[s]; rgba[d + 1] = line[s + 1]; rgba[d + 2] = line[s + 2]; rgba[d + 3] = 255; }
      else if (chans === 1) { rgba[d] = rgba[d + 1] = rgba[d + 2] = line[s]; rgba[d + 3] = 255; }
      else { rgba[d] = rgba[d + 1] = rgba[d + 2] = line[s]; rgba[d + 3] = line[s + 1]; }
    }
    rows.push(rgba);
  }
  return { width: w, height: h, rows };
}

function pngChunk(kind, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

function pngWrite(width, rows) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(rows.length, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const zero = Buffer.alloc(1);
  const raw = Buffer.concat(rows.flatMap((r) => [zero, r]));
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })), pngChunk('IEND', Buffer.alloc(0))]);
}

// Where the kit page's scroller shows content without a bar over it, in CSS
// px of the viewport: top and bottom of the scroller's box, and the clear
// band inside it (below every bar fixed or stuck along its top, above every
// bar fixed along its bottom). Measured with the scroller part-way down, so
// sticky heads are in their stuck place. Also the columns beside the scroller
// (the sidebar on its left, its scrollbar on its right). Leaves the scroller
// where it found it.
const GEOMETRY_JS = `((js) => {
  const sc = (0, eval)(js);
  const isDoc = sc === document.scrollingElement || sc === document.documentElement;
  const box = isDoc ? { top: 0, bottom: window.innerHeight, left: 0, width: window.innerWidth } : sc.getBoundingClientRect();
  // The scroller's own columns: what lies left of it (the sidebar) and right
  // of its content box (its scrollbar) stays put while it scrolls.
  const left = Math.max(0, box.left);
  const contentRight = isDoc ? window.innerWidth : box.left + sc.clientLeft + sc.clientWidth;
  const top = Math.max(0, box.top);
  const bottom = Math.min(window.innerHeight, box.bottom);
  const was = sc.scrollTop;
  sc.scrollTop = Math.min(600, sc.scrollHeight - sc.clientHeight);
  let clearTop = top; let clearBottom = bottom;
  for (const el of document.querySelectorAll('body *')) {
    const pos = getComputedStyle(el).position;
    if (pos !== 'fixed' && pos !== 'sticky') continue;
    const r = el.getBoundingClientRect();
    if (r.width < box.width * 0.5 || r.height <= 0 || r.height > window.innerHeight * 0.4) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    if (r.top <= clearTop + 2 && r.bottom > clearTop) clearTop = Math.max(clearTop, r.bottom);
    else if (r.bottom >= clearBottom - 2 && r.top < clearBottom) clearBottom = Math.min(clearBottom, r.top);
  }
  sc.scrollTop = was;
  return { top, bottom, clearTop, clearBottom, left, contentRight, vh: window.innerHeight };
})`;

// Scroll the kit page's scroller to `y` CSS px, wait for paint, and return
// where it really is (and how far it can go).
async function scrollTo(page, y) {
  return page.evaluate(async ({ js, to }) => {
    const sc = (0, eval)(js);
    sc.scrollTop = to;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 250));
    return { at: sc.scrollTop, max: sc.scrollHeight - sc.clientHeight };
  }, { js: SCROLLER_JS, to: y });
}

// The whole kit page, taken slice by slice and stitched (see the header).
async function shootWholePage(page, cdp, width, file) {
  await growPage(cdp, width, WINDOW_HEIGHT);
  // macOS draws overlay scrollbars over the content, so a thumb would show in
  // every slice. Hide every scrollbar for these shots only (overlay bars take
  // no room, so nothing moves); the style goes again in the finally below.
  await page.evaluate(() => {
    const st = document.createElement('style');
    st.id = 'kit-shots-no-scrollbars';
    st.textContent = '*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important}';
    document.head.appendChild(st);
  });
  // The walk always ends scrolled back to the top with scrollbars shown again,
  // even when a slice check throws.
  const out = [];
  let width2 = 0;
  try {
    await page.waitForTimeout(500);
    const g = await page.evaluate(`${GEOMETRY_JS}(${JSON.stringify(SCROLLER_JS)})`);
    const D = SHOT_SCALE;
    const px = (v) => Math.round(v * D);
    const clearTop = px(g.clearTop); const clearBottom = px(g.clearBottom); const top = px(g.top);
    const lead = clearTop - top; // content rows hidden under the top bars
    const left = px(g.left); const contentRight = px(g.contentRight);
    let filler = null; // a row of the first slice: what the side columns show below their own content
    let covered = 0; // content rows (device px, from the scroller's top) already taken
    let pos = await scrollTo(page, 0);
    // Every slice is one whole viewport at SHOT_SCALE; a short or tall one
    // would shift every row after it.
    const vh = await page.evaluate(() => window.innerHeight);
    const sliceH = Math.round(vh * D);
    const MAX_SLICES = 400;
    let done = false;
    for (let i = 0; i < MAX_SLICES; i += 1) {
      const shot = pngRead(await page.screenshot({ animations: 'disabled' }));
      width2 = width2 || shot.width;
      if (shot.width !== width2) throw new Error(`slice ${i} is ${shot.width}px wide, not ${width2}px`);
      if (shot.height !== sliceH) throw new Error(`slice ${i} is ${shot.height}px tall, not ${sliceH}px`);
      const st = px(pos.at);
      const last = pos.at >= pos.max - 0.5;
      // Viewport row where the first untaken content row sits in this slice.
      const from = i === 0 ? 0 : top + (covered - st);
      const to = last ? shot.height : clearBottom;
      if (i === 0) filler = shot.rows[Math.min(clearBottom, shot.height) - 1];
      for (let y = Math.max(0, from); y < Math.min(to, shot.height); y += 1) {
        let row = shot.rows[y];
        // After the first slice, the columns beside the scroller (which do not
        // scroll) would draw the sidebar and the scrollbar thumb again: they
        // show what they show below their own content instead, as one tall
        // window would. Rows under the bottom bars of the last slice stay whole.
        if (i > 0 && y < clearBottom && (left > 0 || contentRight < width2)) {
          row = Buffer.from(row);
          if (left > 0) filler.copy(row, 0, 0, left * 4);
          if (contentRight < width2) filler.copy(row, contentRight * 4, contentRight * 4, width2 * 4);
        }
        out.push(row);
      }
      if (last) { done = true; break; }
      covered = st + (clearBottom - top);
      pos = await scrollTo(page, (covered - lead) / D);
      if (px(pos.at) <= st) throw new Error('the kit page did not scroll');
    }
    if (!done) throw new Error(`the kit page needs more than ${MAX_SLICES} slices`);
  } finally {
    await scrollTo(page, 0);
    await page.evaluate(() => { const st = document.getElementById('kit-shots-no-scrollbars'); if (st) st.remove(); });
  }
  fs.writeFileSync(file, pngWrite(width2, out));
  return { width: width2, height: out.length };
}

// The kit page with the theme set, after a reload so the boot path runs.
async function openKit(page, theme) {
  await page.evaluate((mode) => {
    localStorage.setItem('sa_dev_screen', 'kit');
    let t = {};
    try { t = JSON.parse(localStorage.getItem('sa_theme') || '{}') || {}; } catch (_) { t = {}; }
    localStorage.setItem('sa_theme', JSON.stringify({ ...t, mode }));
  }, theme);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-kit-page]', { timeout: 15000 });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  // Let theme transitions (--dur-slow) settle before the shutter.
  await page.waitForTimeout(900);
  return page.evaluate(() => document.documentElement.dataset.mode || '');
}

// The selector for one tray: a kit entry's data-kit-id, or the live row's data-kit-live.
const hook = (id) => (id === 'live' ? '[data-kit-live="live"]' : `[data-kit-id="${id}"]`);

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.out, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-kit-shots-'));
  const errors = [];
  const saved = [];
  let app;
  try {
    try {
      app = await electron.launch({
        args: [ROOT],
        env: { ...process.env, SA_USER_DATA_DIR: dataDir },
        timeout: 45000,
      });
    } catch (e) {
      console.log(`LAUNCH_FAILED: ${e.message}`);
      return 2;
    }
    const page = await app.firstWindow({ timeout: 30000 });
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForTimeout(2500);
    if (opts.reduceMotion) await page.emulateMedia({ reducedMotion: 'reduce' });

    const actual = await setWindowSize(app, page, opts.width, WINDOW_HEIGHT);
    if (actual !== opts.width) console.log(`VIEWPORT_WARN: asked for ${opts.width}px, the window is ${actual}px`);
    const cdp = await page.context().newCDPSession(page);

    for (const theme of ['light', 'dark']) {
      const mode = await openKit(page, theme);
      if (mode !== theme) console.log(`THEME_WARN: asked for ${theme}, the page says "${mode}"`);
      // The live row ("Try it", Task 19L) carries data-kit-live, not
      // data-kit-id, so the stills keep one hook each (r19-kit-page.test.js).
      const ids = await page.$$eval('[data-kit-live], [data-kit-id]', (els) => els.map((el) => el.getAttribute('data-kit-live') || el.getAttribute('data-kit-id')));
      const want = opts.only ? [opts.only] : ids;
      if (opts.only && !ids.includes(opts.only)) {
        console.log(`MISSING: no kit entry "${opts.only}" on the page (it has: ${ids.join(', ') || 'none'})`);
        return 2;
      }
      const sideways = await page.evaluate(() => {
        // The page itself and every box that could scroll it sideways.
        const over = (el) => (el ? el.scrollWidth - el.clientWidth : 0);
        let max = over(document.querySelector('[data-kit-page]'));
        for (let el = document.querySelector('[data-kit-page]'); el; el = el.parentElement) {
          const ox = getComputedStyle(el).overflowX;
          if (ox === 'auto' || ox === 'scroll' || el === document.documentElement) max = Math.max(max, over(el));
        }
        return max;
      });
      if (sideways > 0) errors.push(`layout: the kit page scrolls sideways by ${sideways}px at ${actual}px (${theme})`);
      for (const id of want) {
        const file = shotName(id, theme, opts);
        // Below the fixed topbar (which would cover the tray head), then
        // the page grown to hold the whole tray, at 2x.
        const need = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return 0;
          el.style.scrollMarginTop = '120px';
          el.scrollIntoView({ block: 'start' });
          el.style.scrollMarginTop = '';
          const r = el.getBoundingClientRect();
          return Math.ceil(r.top + r.height);
        }, hook(id));
        await growPage(cdp, actual, need + 40);
        await page.waitForTimeout(400);
        await page.locator(hook(id)).screenshot({ path: file, animations: 'disabled' });
        await restorePage(cdp);
        await page.waitForTimeout(300);
        saved.push(file);
      }
      if (!opts.only) {
        const file = shotName('page', theme, opts);
        await shootWholePage(page, cdp, actual, file);
        saved.push(file);
        await restorePage(cdp);
        await page.waitForTimeout(300);
      }
    }
  } finally {
    if (app) await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  for (const f of saved) console.log(`SAVED: ${path.relative(ROOT, f)}`);
  if (errors.length) {
    console.log(`ERRORS (${errors.length}):`);
    for (const e of errors) console.log(`  ${e}`);
    return 1;
  }
  console.log('OK: no console errors');
  return 0;
}

main().then((code) => process.exit(code), (err) => {
  console.log(`FAILED: ${err && err.stack ? err.stack : err}`);
  process.exit(2);
});
