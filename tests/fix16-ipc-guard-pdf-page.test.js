'use strict';

// fix16 ipc-guard (break-it sweep ipc-surface-r1-5): the offscreen window that
// prints reports / the Help guide to PDF ran the renderer-supplied HTML with
// JavaScript on, no CSP, no navigation guard, from a file:// page; the guide's
// regex filter is bypassable (<iframe srcdoc="&lt;script&gt;…">). Now the page
// runs with JS off in a sandbox, under a CSP that allows only inline styles and
// data:/sa-cover: images, and cannot navigate or open windows. Every assertion
// failed on the pre-fix code.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-pdf-'));
const windows = [];
class FakeBW {
  constructor(opts) {
    this.opts = opts;
    this.handlers = {};
    this.openHandler = null;
    this.loadedHtml = null;
    this._destroyed = false;
    const self = this;
    this.webContents = {
      on(ev, fn) { (self.handlers[ev] = self.handlers[ev] || []).push(fn); },
      once(ev, fn) { (self.handlers['once:' + ev] = self.handlers['once:' + ev] || []).push(fn); },
      setWindowOpenHandler(fn) { self.openHandler = fn; },
      printToPDF: async () => Buffer.from('%PDF-1.4 fake'),
    };
    windows.push(this);
  }
  loadURL(url) {
    this.loadedUrl = url;
    this.loadedHtml = fs.readFileSync(new URL(url), 'utf8');
    this.fileMode = fs.statSync(new URL(url)).mode & 0o777;
    for (const fn of this.handlers['once:did-finish-load'] || []) fn();
  }
  isDestroyed() { return this._destroyed; }
  destroy() { this._destroyed = true; }
}
function stub(spec, exports) {
  const r = require.resolve(spec);
  require.cache[r] = { id: r, filename: r, loaded: true, exports };
}
stub('electron-log', { info() {}, warn() {}, error() {}, debug() {} });
stub('electron', {
  ipcMain: { handle() {}, on() {}, removeAllListeners() {} },
  BrowserWindow: FakeBW,
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0', isPackaged: false },
  dialog: {},
});
const H = require('../electron/ipc-handlers');
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {} });

const HOSTILE = '<!doctype html><html><head><title>R</title></head><body>'
  + '<iframe srcdoc="&lt;script&gt;fetch(\'https://example.invalid\')&lt;/script&gt;"></iframe>'
  + '<img src="https://example.invalid/x.png"><a href="file:///etc/hosts">x</a></body></html>';

test('the PDF page runs with JavaScript off, sandboxed, and cannot navigate or open windows', async () => {
  windows.length = 0;
  const out = path.join(TEST_BASE, 'out.pdf');
  await H._generatePdf(HOSTILE, out, null);
  assert.equal(windows.length, 1);
  const w = windows[0];
  assert.equal(w.opts.webPreferences.javascript, false);
  assert.equal(w.opts.webPreferences.sandbox, true);
  assert.equal(w.opts.webPreferences.nodeIntegration, false);
  assert.equal(w.opts.webPreferences.contextIsolation, true);
  assert.ok(w.openHandler, 'window.open handler set');
  assert.deepEqual(w.openHandler({ url: 'https://example.invalid' }), { action: 'deny' });
  const nav = w.handlers['will-navigate'] || [];
  assert.ok(nav.length, 'will-navigate guarded');
  let prevented = false;
  nav[0]({ preventDefault() { prevented = true; } }, 'file:///etc/hosts');
  assert.equal(prevented, true);
  assert.ok(w._destroyed, 'window destroyed');
  assert.ok(fs.existsSync(out));
});

const cspOf = (html) => {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  return m ? m[1] : null;
};
const directives = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim()).filter(Boolean)
  .map((d) => { const [k, ...v] = d.split(/\s+/); return [k, v]; }));

test('the printed HTML carries a CSP that allows nothing but inline styles, data:/sa-cover: images and local fonts', async () => {
  windows.length = 0;
  await H._generatePdf(HOSTILE, path.join(TEST_BASE, 'out2.pdf'), null);
  const html = windows[0].loadedHtml;
  assert.match(html, /^<!doctype html><meta http-equiv="Content-Security-Policy" content="[^"]+"><html><head>/,
    'the CSP meta comes right after the doctype, before anything the document says');
  const d = directives(cspOf(html));
  assert.deepEqual(d['default-src'], ["'none'"]);
  assert.deepEqual(d['img-src'], ['data:', 'sa-cover:']);
  assert.deepEqual(d['style-src'], ["'unsafe-inline'"]);
  assert.deepEqual(d['font-src'], ['data:', 'file:']);
  assert.deepEqual(d['base-uri'], ["'none'"]);
  assert.deepEqual(d['form-action'], ["'none'"]);
  assert.equal(d['script-src'], undefined);
  assert.doesNotMatch(cspOf(html), /https?:|\*/);
  assert.equal(windows[0].fileMode, 0o600, 'temp page readable by this user only');
  assert.ok(html.includes('<iframe srcdoc='), 'the document itself is not rewritten');
});

test('_withPdfCsp wraps a fragment with no doctype: the meta goes first', () => {
  const frag = H._withPdfCsp('<header>x</header><p>y</p>');
  assert.match(frag, /^<meta http-equiv="Content-Security-Policy"/);
  assert.ok(frag.endsWith('<header>x</header><p>y</p>'));
});

// Critic C2: the meta used to go after the first "<head" text, which can sit in
// a comment or an attribute, and then no CSP applied at all.
test('hostile placement: a <head> inside a comment, an attribute or a title cannot capture the CSP meta', () => {
  const variants = {
    comment: '<!doctype html><!-- <head> --><html><head><title>R</title></head><body><img src="https://example.invalid/b.png"></body></html>',
    attribute: '<!doctype html><html><body data-x="<head>"><img src="https://example.invalid/b.png"></body></html>',
    title: '<!DOCTYPE html><html><head><title>&lt;head&gt; <head></title></head><body></body></html>',
    leadingComment: '<!-- built by report.js --><!doctype html><html><head></head><body></body></html>',
  };
  for (const [name, html] of Object.entries(variants)) {
    const out = H._withPdfCsp(html);
    const at = out.indexOf('<meta http-equiv="Content-Security-Policy"');
    const before = out.slice(0, at);
    assert.ok(at >= 0, name);
    assert.match(before, /^(?:\s*<!--[\s\S]*?-->\s*)*(?:<!doctype[^>]*>)?$/i, `${name}: only a doctype (and leading comments) precede the CSP`);
    assert.ok(!/<!--(?![\s\S]*-->)/.test(before), `${name}: not inside an open comment`);
    assert.equal(out.slice(0, at) + out.slice(out.indexOf('>', at) + 1), html, `${name}: the document is otherwise unchanged`);
  }
  // A leading comment must not push the doctype after the meta (quirks mode).
  assert.match(H._withPdfCsp(variants.leadingComment), /^<!-- built by report\.js --><!doctype html><meta /);
});

test('a meta refresh is defused (CSP does not cover it), however it is written', () => {
  // Round-2 critic R2-3: an entity-encoded value and a '>' inside an earlier
  // attribute both slipped past a value-matching regex.
  const variants = {
    plain: '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://example.invalid/"><META HTTP-EQUIV=Refresh content="0"></head></html>',
    entityValue: '<!doctype html><meta http-equiv="re&#x66;resh" content="0;url=file:///etc/hosts">',
    gtInEarlierAttr: '<!doctype html><meta content="0;url=x>y" http-equiv="refresh">',
    noSpaceAfterQuote: '<!doctype html><meta content="0;url=x"http-equiv="refresh">',
    secondCsp: '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src *">',
  };
  for (const [name, html] of Object.entries(variants)) {
    const out = H._withPdfCsp(html);
    const pragmas = out.match(/http-equiv/gi) || [];
    assert.equal(pragmas.length, 1, `${name}: only the inserted CSP keeps an http-equiv → ${out}`);
    assert.ok(out.includes(`<meta http-equiv="Content-Security-Policy" content="${H.PDF_PAGE_CSP}">`), `${name}: ours is intact`);
  }
});

// Critic C3: the summary export embeds the app's Hanken Grotesk by file URL;
// a font-src without file: printed it in the system fallback.
test('every font URL scheme the summary export uses is allowed by the PDF CSP', async () => {
  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'report', 'summary.js')).href);
  // The real export document, as export.save receives it.
  const html = mod.buildSummaryExportHtml(mod.buildSummaryModel({}), 'Summary');
  const faces = html.match(/@font-face\{[^}]*\}/g) || [];
  assert.ok(faces.length > 0, 'the summary export declares its font');
  const schemes = faces.flatMap((f) => [...f.matchAll(/url\('([a-z][\w+.-]*:)/gi)].map((m) => m[1].toLowerCase()));
  assert.ok(schemes.length > 0, 'the font is loaded by URL');
  const allowed = directives(H.PDF_PAGE_CSP)['font-src'];
  for (const s of schemes) assert.ok(allowed.includes(s), `font-src allows ${s}`);
});
