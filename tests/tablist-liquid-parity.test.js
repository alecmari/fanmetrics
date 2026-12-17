'use strict';

// tests/tablist-liquid-parity.test.js
//
// The liquid engine registers containers in one module and their HTML can be
// emitted from another. Source-scan both sides so a newly registered tablist
// cannot silently miss the no-flash pre-stamp (or vice versa).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SOCIAL_ROOT = path.join(ROOT, 'renderer', 'social');

function walkJs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const SOURCE_FILES = walkJs(SOCIAL_ROOT).sort();
const SOURCES = new Map(SOURCE_FILES.map((file) => [file, fs.readFileSync(file, 'utf8')]));

function relative(file) {
  return path.relative(ROOT, file);
}

function constantValue(source, name) {
  const match = source.match(new RegExp(`\\bconst\\s+${name}\\s*=\\s*['"]([^'"]+)['"]`));
  return match && match[1];
}

function resolveTemplate(value, source) {
  return value.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (whole, name) => constantValue(source, name) || whole);
}

function registrations() {
  const found = [];
  for (const [file, source] of SOURCES) {
    for (const match of source.matchAll(/registerTablist\(\s*\{([\s\S]*?)\}\s*\);/g)) {
      const spec = match[1];
      const id = spec.match(/\bid:\s*['"]([^'"]+)['"]/);
      const selector = spec.match(/\bselector:\s*(?:['"]([^'"]+)['"]|`([^`]+)`)/);
      assert.ok(id, `${relative(file)} registration has an id`);
      assert.ok(selector, `${relative(file)} registration has a literal selector`);
      found.push({
        file,
        id: id[1],
        selector: resolveTemplate(selector[1] || selector[2], source),
      });
    }
  }
  return found;
}

function htmlTags() {
  const found = [];
  for (const [file, source] of SOURCES) {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const match of code.matchAll(/<[a-z][\w-]*\b[^>]*>/gi)) {
      found.push({ file, tag: match[0], source });
    }
  }
  return found;
}

function attr(tag, name, source) {
  const match = tag.match(new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`));
  return match && resolveTemplate(match[1] || match[2], source);
}

function selectorMatchesTag(selector, tag) {
  const terminal = selector.trim().split(/\s+/).at(-1);
  if (terminal.startsWith('#')) return attr(tag.tag, 'id', tag.source) === terminal.slice(1);
  if (terminal.startsWith('.')) {
    const classes = (attr(tag.tag, 'class', tag.source) || '').split(/\s+/);
    return classes.includes(terminal.slice(1));
  }
  throw new Error(`unsupported registerTablist selector '${selector}'`);
}

// `.pal-listbox` already has the CSS handover (`[data-liquid="on"]` moves its
// active-row tint to `.pal-liquid`), but its transient markup intentionally
// lacks the pre-stamp TODAY. Keep this exception explicit so only new drift
// fails the parity check.
const KNOWN_EXCEPTIONS = new Set(['.pal-listbox']);

test('tablist-liquid parity: registrations and emitted pre-stamps derive from renderer call sites', () => {
  const registered = registrations();
  const tags = htmlTags();
  const registeredSelectors = new Set(registered.map((entry) => entry.selector));

  const unstampedRegistrations = [];
  for (const registration of registered) {
    const containers = tags.filter((tag) => selectorMatchesTag(registration.selector, tag));
    assert.ok(containers.length > 0,
      `${registration.id} (${registration.selector}) resolves to an emitted container`);

    const unstamped = containers.filter((container) => !container.tag.includes('liquidReadyAttr()'));
    if (unstamped.length) {
      unstampedRegistrations.push(registration.selector);
      assert.ok(KNOWN_EXCEPTIONS.has(registration.selector),
        `${registration.id} (${registration.selector}) emits without liquidReadyAttr(): ${unstamped.map((tag) => relative(tag.file)).join(', ')}`);
    } else {
      assert.ok(!KNOWN_EXCEPTIONS.has(registration.selector),
        `${registration.id} (${registration.selector}) is stamped and must not remain an exception`);
    }
  }

  assert.deepEqual([...new Set(unstampedRegistrations)].sort(), [...KNOWN_EXCEPTIONS].sort(),
    'the known-exceptions list is the complete set of registered containers without a pre-stamp');

  const stampedContainers = tags.filter((tag) => tag.tag.includes('liquidReadyAttr()'));
  assert.ok(stampedContainers.length > 0, 'the renderer emits liquid pre-stamps');
  for (const container of stampedContainers) {
    assert.ok(registered.some((registration) => selectorMatchesTag(registration.selector, container)),
      `${relative(container.file)} stamps a container that has a registerTablist() call (${container.tag})`);
  }

  // 2026-09-24 optimize-16 (U16): the sidebar deliberately RE-registers the
  // same 'chrome-tabs' id on the y axis (layout/shell.js) over the engine's
  // default (liquid-indicator.js); a same-id re-registration replaces, so the
  // invariant is one registration per selector PER ID, not per call site.
  const ids = new Set(registered.map((entry) => entry.id));
  assert.equal(registeredSelectors.size, ids.size,
    'each registered selector owns one container registration (re-registration keeps its id)');
});
