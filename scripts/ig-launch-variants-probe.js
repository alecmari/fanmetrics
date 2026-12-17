#!/usr/bin/env node
// 2026-09-27 optimize-16: renamed from ig-launch-variants-probe.js so a bare `node --test` can never launch it (it opens real browser profiles).
/**
 * Try several Playwright launch variants to isolate the macOS-26 SIGTRAP.
 */

const path = require('path');
const os = require('os');
const fs = require('fs');

const userData = path.join(os.homedir(), 'Library/Application Support/Fanmetrics');
const username = 'themrsynthman';
const profileDir = path.join(userData, 'ig-sessions', username);

process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');
const { chromium } = require('playwright-core');
const execPath = chromium.executablePath();
console.log('exec:', execPath);

function cleanLocks() {
  for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    try { fs.rmSync(path.join(profileDir, f), { force: true }); } catch(_) {}
  }
}

async function tryVariant(name, fn) {
  cleanLocks();
  const t0 = Date.now();
  let ctx = null;
  try {
    ctx = await fn();
    const page = ctx.pages()[0] || await ctx.newPage();
    await page.goto('about:blank', { timeout: 15_000 });
    console.log(`[${name}] OK in ${Date.now() - t0}ms`);
  } catch (err) {
    console.log(`[${name}] FAIL in ${Date.now() - t0}ms — ${err.message.split('\n')[0]}`);
  } finally {
    if (ctx) { try { await ctx.close(); } catch(_) {} }
  }
}

(async () => {
  // Variant 1: current behavior — persistent + default (pipe)
  await tryVariant('persistent-default', () =>
    chromium.launchPersistentContext(profileDir, {
      headless: true,
      executablePath: execPath,
      args: ['--disable-blink-features=AutomationControlled', '--disable-crash-reporter', '--disable-breakpad', '--disable-gpu'],
    })
  );

  // Variant 2: persistent, force WebSocket (ignoreDefaultArgs: ['--remote-debugging-pipe'])
  await tryVariant('persistent-ws', () =>
    chromium.launchPersistentContext(profileDir, {
      headless: true,
      executablePath: execPath,
      ignoreDefaultArgs: ['--remote-debugging-pipe'],
      args: ['--disable-blink-features=AutomationControlled', '--disable-crash-reporter', '--disable-breakpad', '--disable-gpu'],
    })
  );

  // Variant 3: non-persistent launch — use chromium.launch + newContext
  await tryVariant('nonpersistent-default', async () => {
    const browser = await chromium.launch({ headless: true, executablePath: execPath });
    return browser.newContext();
  });

  // Variant 4: persistent + headless: 'shell' (new headless mode) — only in newer playwright
  await tryVariant('persistent-headless-shell-mode', () =>
    chromium.launchPersistentContext(profileDir, {
      headless: 'shell',
      executablePath: execPath,
    })
  );

  // Variant 5: persistent headless=false (headed) — sanity check
  await tryVariant('persistent-headed', () =>
    chromium.launchPersistentContext(profileDir, {
      headless: false,
      executablePath: execPath,
    })
  );

  // Variant 6: non-persistent headed — can we show a login window?
  await tryVariant('nonpersistent-headed', async () => {
    const browser = await chromium.launch({ headless: false, executablePath: execPath });
    return browser.newContext();
  });

  // Variant 7: non-persistent with storageState persistence — round-trip test
  const storagePath = path.join(profileDir, 'storage.json');
  await tryVariant('nonpersistent-storagestate-save', async () => {
    const browser = await chromium.launch({ headless: true, executablePath: execPath });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('https://example.com/', { timeout: 15_000 });
    await ctx.storageState({ path: storagePath });
    return ctx;
  });
  await tryVariant('nonpersistent-storagestate-load', async () => {
    const browser = await chromium.launch({ headless: true, executablePath: execPath });
    return browser.newContext({ storageState: storagePath });
  });
})();
