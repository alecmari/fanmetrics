'use strict';

// tests/r19-d-shared-press-only.test.js — 1.9 Plan D, Group 0, Task 13: every
// popover trigger drawn by shared code opens on a press, Enter, Space or I,
// and never on hover (ruling R68). The four that still opened on hover (the
// stamp with a pop, headCluster's +N, the disabled chip's ⓘ and +N more) now
// write popPressAttrs; sourceChip stays a hint that opens nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let ST;
let CH;
let FK;
let POP;
let FL;
let PC;
test.before(async () => {
  ST = await import(url('components', 'stamp.js'));
  CH = await import(url('components', 'chips.js'));
  FK = await import(url('components', 'figure-kit.js'));
  POP = await import(url('components', 'popover.js'));
  FL = await import(url('core', 'focus-layers.js'));
  PC = await import(url('components', 'popover-content.js'));
});

const PRESS = /data-pop="[^"]+" data-pop-press aria-haspopup="dialog" aria-expanded="false"/;
const DISABLED_WITH_REASON = { label: 'Weekly', variant: 'select', disabled: true, reason: { pop: 'why:weekly' } };

test('every shared popover trigger is press-only', () => {
  for (const html of [
    ST.stamp({ text: 'Nov 9', pop: 'stamp:spotify' }),
    ST.headCluster({ src: 'Spotify', mark: '<i>m</i>', badges: ['<b>1</b>', '<b>2</b>'], stamp: '<s>t</s>', pop: 'more:spotify' }),
    CH.chip(DISABLED_WITH_REASON),
    CH.morePop(3, 'more:posts', 'posts'),
    FK.infoTip('Counted from the last capture.'),
  ]) {
    assert.match(html, PRESS, html);
    assert.doesNotMatch(html, /aria-expanded="false"[^>]*aria-expanded=/, 'one aria-expanded');
  }
});
test('classes, data-action, labels and text are unchanged', () => {
  assert.match(ST.stamp({ text: 'Nov 9', pop: 'stamp:spotify', ariaLabel: 'Captured Nov 9' }),
    /^<button class="stm stm--section" type="button" data-action="pop" data-pop="stamp:spotify" data-pop-press aria-haspopup="dialog" aria-expanded="false" aria-label="Captured Nov 9"><span class="nd">Nov&nbsp;9<\/span><span class="stm__i" aria-hidden="true">ⓘ<\/span><\/button>$/);
  assert.match(ST.headCluster({ src: 'Spotify', mark: '<i>m</i>', badges: ['<b>1</b>', '<b>2</b>'], stamp: '<s>t</s>', pop: 'more:spotify' }),
    /<button class="stm-more" type="button" data-action="pop" data-pop="more:spotify" data-pop-press aria-haspopup="dialog" aria-expanded="false" aria-label="2 more, show details">\+2<\/button>/);
  assert.match(CH.chip(DISABLED_WITH_REASON),
    /<button class="whyq" type="button" data-action="pop" data-pop="why:weekly" data-pop-press aria-haspopup="dialog" aria-expanded="false" aria-label="Why Weekly is unavailable">ⓘ<\/button>/);
  assert.match(CH.morePop(3, 'more:posts', 'posts'),
    /^<button class="wmore" type="button" data-action="pop" data-pop="more:posts" data-pop-press aria-haspopup="dialog" aria-expanded="false" aria-label="Show the remaining 3 posts">/);
  assert.match(ST.stamp({ text: 'Nov 9', pop: 'a"b' }), /data-pop="a&quot;b"/, 'the key is still escaped');
});
test('a hover never opens them; a press does, and Escape closes it with focus back', async () => {
  const doc = new KitDocument();
  class MO { constructor(cb) { this.cb = cb; } observe() {} disconnect() {} }
  const restore = install(doc, { MutationObserver: MO, getComputedStyle: () => ({ animationDuration: '0s', getPropertyValue: () => '' }) });
  FL.__resetFocusLayersForTest();
  POP.__resetPopoverForTest();
  const unreg = PC.registerPopKeys({ 'stamp:': () => '<div class="pb">Captured Nov 9 on the studio Mac.</div>' }, { replace: true });
  try {
    POP.initPopover();
    for (const html of [
      ST.stamp({ text: 'Nov 9', pop: 'stamp:spotify' }),
      ST.headCluster({ src: 'Spotify', mark: '<i>m</i>', badges: ['<b>1</b>', '<b>2</b>'], stamp: '<s>t</s>', pop: 'stamp:more' }),
      CH.chip({ ...DISABLED_WITH_REASON, reason: { pop: 'stamp:why' } }),
      CH.morePop(3, 'stamp:posts', 'posts'),
    ]) {
      const [wrap] = await mount(doc, `<div>${html}</div>`);
      const btn = wrap.querySelector('[data-pop-press]');
      doc.fire('pointerover', { target: btn, pointerType: 'mouse' });
      assert.equal(POP.popoverAnchor(), null, `a hover opens nothing: ${btn.getAttribute('data-pop')}`);
      btn.focus(); btn.click(); assert.equal(POP.popoverAnchor(), btn, `a press opens it: ${btn.getAttribute('data-pop')}`);
      doc.key('Escape');
      assert.equal(POP.popoverAnchor(), null); assert.equal(doc.activeElement, btn);
      wrap.remove();
    }
  } finally {
    unreg();
    POP.__resetPopoverForTest();
    FL.__resetFocusLayersForTest();
    restore();
  }
});
test('sourceChip is a hint, not a trigger', () => assert.doesNotMatch(ST.sourceChip('Spotify'), /data-pop/));

// ── no shared file writes a data-pop of its own ─────────────────────────────

const SHARED = ['components', 'layout', 'core', 'adapters/_shared', 'overlays/what-else'];
const ENGINE = ['components/popover.js', 'components/kit/source-card.js', 'components/glass-pilot-motion.js'];
const WRITES = /['"`]data-pop['"=]|data-pop="/;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
// Comments name the attribute in prose; only code counts.
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
function filesWriting(re, roots) {
  const out = [];
  for (const r of roots) {
    for (const f of walk(path.join(SOCIAL, r))) {
      if (re.test(code(fs.readFileSync(f, 'utf8')))) out.push(path.relative(SOCIAL, f).split(path.sep).join('/'));
    }
  }
  return out;
}
// A line that writes data-pop is fine when it is popPressAttrs(...) itself, a
// data-pop-panel, or a read (getAttribute, hasAttribute, closest,
// querySelector). infoTip's catch branch is the one other line: it runs only
// if popPressAttrs throws, which it does only for an empty key, and infoTip
// returns '' before that for an empty sentence (figure-kit.js, not this task).
const FALLBACK = { 'components/figure-kit.js': /attrs = ` data-pop="\$\{escapeHtml\(FK_POP_PREFIX \+ s\)\}"`;/ };
function onlyPopPressOrPanel(f) {
  const lines = code(fs.readFileSync(path.join(SOCIAL, f), 'utf8')).split('\n').filter((l) => WRITES.test(l));
  return lines.every((l) => /popPressAttrs\(/.test(l) || /data-pop-panel/.test(l)
    || /(getAttribute|hasAttribute|closest|querySelector(All)?)\(\s*['"`][^'"`]*data-pop/.test(l)
    || /getAttribute\('data-pop'\)/.test(l)
    || (FALLBACK[f] && FALLBACK[f].test(l)));
}

test('no shared file writes a data-pop of its own any more', () => {
  const writers = filesWriting(WRITES, SHARED).filter((f) => !ENGINE.includes(f));
  assert.ok(writers.length > 0, 'the scan found the shared files that name data-pop');
  assert.deepEqual(writers.filter((f) => !onlyPopPressOrPanel(f)), []);
});
test('stamp.js and chips.js take popPressAttrs from the kit', () => {
  for (const f of ['stamp.js', 'chips.js']) {
    assert.match(fs.readFileSync(path.join(SOCIAL, 'components', f), 'utf8'), /import \{ popPressAttrs \} from '\.\/kit\/source-card\.js';/);
  }
});
