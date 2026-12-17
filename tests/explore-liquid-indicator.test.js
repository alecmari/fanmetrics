'use strict';

// Explore's two-segment indicator is driven by the shared liquid engine. Keep
// the consumer-specific contract here because a CSS transform transition is
// easy to reintroduce while tuning the no-JS fallback and it makes every rAF
// frame chase a second interpolation.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const QUESTION_BAR = read('renderer', 'social', 'screens', 'explore', 'question-bar.js');
const EXPLORE_CSS = read('renderer', 'social', 'styles', '20-explore.css');
const MUSIC_CSS = read('renderer', 'social', 'styles', '20-music.css');

function ruleBody(css, selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `missing ${selector} rule`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  assert.ok(close > open, `unterminated ${selector} rule`);
  return css.slice(open + 1, close);
}

test('Explore liquid indicator does not double-interpolate the shared engine frames', () => {
  assert.match(QUESTION_BAR, /id: 'explore-segments'/);
  // S9 · U4 (audit batch 1, Low advisory a): the disabled seats are excluded
  // from the tablist's own item query.
  assert.match(QUESTION_BAR, /itemSelector: '\.xseg-tab:not\(\.off\)'/);
  assert.match(QUESTION_BAR, /indicatorClass: 'xseg-pill'/);

  const explorePill = ruleBody(EXPLORE_CSS, '.expl-chassis .xseg-pill');
  const musicPill = ruleBody(MUSIC_CSS, '.mus-subnav .xtabs .tab-liquid');
  assert.doesNotMatch(explorePill, /\btransition\s*:/,
    'Explore must not transition each transform write from the rAF-driven engine');
  assert.doesNotMatch(musicPill, /\btransition\s*:/,
    'Music remains the transition-free reference consumer');
});
test('Explore indicator keeps only the declarative fallback transform outside engine handoff', () => {
  // OWNER RULING 10.6a (2026-08-27) — the segment row became a vertical rail;
  // the fallback travel and the engine-handoff anchor moved from the
  // horizontal channel (translateX / left) to the vertical one
  // (translateY / top), the exact one-word flip components/liquid-
  // indicator.js's `axis: 'y'` is built for (screens/settings/rail.js's own
  // vertical rail already proves the same flip). Nothing else about the
  // no-DOM-read mechanism (D-U50-1) changed.
  // 2026-09-24 optimize-16: U5 item 52 put the seats back in a horizontal row,
  // so the fallback travel and the engine anchor return to translateX / left.
  assert.match(EXPLORE_CSS,
    /\.expl-chassis \.xseg\[data-seg-index="1"\] \.xseg-pill\s*\{\s*transform:\s*translateX\(100%\);/,
    'the no-JS selected-state fallback remains available');
  assert.match(EXPLORE_CSS,
    /\.expl-chassis \.xseg\[data-liquid="on"\] \.xseg-pill\s*\{[\s\S]*?left:\s*0;/,
    'the engine handoff still anchors the indicator to the measured container origin');
});
