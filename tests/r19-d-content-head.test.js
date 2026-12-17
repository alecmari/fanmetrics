'use strict';

// tests/r19-d-content-head.test.js — 1.9 Plan D, Content Task 1: the page
// head. Content has one page title (the shared pageHead, never its own
// .ctnt-title) and its Posts | Table | Calendar switch is the kit K2
// segmented, `data-action="content-view"`, writing the same store key
// (ctx.contentFilters.view) the retired .xtabs switch wrote.
//
// Plan deviation (kit wins): the plan's test asked for role="radiogroup" /
// role="radio" / aria-checked; the kit segmented is role="tablist" /
// role="tab" / aria-selected, so this file asserts the kit's own roles.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

async function mods() {
  const view = await import(url('screens', 'content', 'view.js'));
  const filters = await import(url('screens', 'content', 'filters.js'));
  const rail = await import(url('screens', 'content', 'rail.js'));
  await import(url('screens', 'content', 'handlers.js'));
  const events = await import(url('core', 'events.js'));
  return { view, filters, rail, events };
}

async function fixtureCtx({ view = 'posts', plats = [] } = {}) {
  const { filters, rail } = await mods();
  return {
    route: 'content',
    activeArtistId: null,
    contentView: view,
    contentFilters: { ...filters.initContentFilters(), view, plats },
    contentRail: rail.initContentRail(),
    contentUniverse: null,
    _render() {},
  };
}

async function renderContentChassisFor(ctx) {
  const { view } = await mods();
  return view.renderContentView(null, ctx);
}

async function mountHtml(html) {
  const doc = new KitDocument();
  await mount(doc, html);
  return doc;
}

// The DOM double's selector engine does not read attribute values with a
// space in them, so a control is found by its aria-label here.
function segByLabel(doc, label) {
  return [...doc.querySelectorAll('[role="tablist"]')].find((el) => el.getAttribute('aria-label') === label) || null;
}

async function runAction(name, data, ctx) {
  const { events } = await mods();
  const fn = events.getRegisteredAction(name, 'content');
  assert.equal(typeof fn, 'function', `${name} is registered for Content`);
  const target = { dataset: { ...data }, getAttribute: () => null, classList: { contains: () => false } };
  await fn(target, ctx, 'click');
}

test('content has one page title and a three-way view switch', async () => {
  const html = await renderContentChassisFor(await fixtureCtx({ view: 'table' }));
  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  assert.match(html, /<h1[^>]*>Content<\/h1>/);
  assert.doesNotMatch(html, /ctnt-title|class="xtabs/);
  const doc = await mountHtml(html);
  const seg = segByLabel(doc, 'Content view');
  assert.ok(seg, 'the kit segmented is drawn');
  assert.deepEqual([...seg.querySelectorAll('[role="tab"]')].map((b) => b.textContent.trim()), ['Posts', 'Table', 'Calendar']);
  assert.equal(seg.querySelector('[aria-selected="true"]').textContent.trim(), 'Table');
  for (const b of seg.querySelectorAll('[role="tab"]')) assert.equal(b.getAttribute('data-action'), 'content-view');
});

test('the head comes before the filter row', async () => {
  const html = await renderContentChassisFor(await fixtureCtx());
  assert.ok(html.indexOf('class="pa-head"') > -1);
  assert.ok(html.indexOf('class="pa-head"') < html.indexOf('id="content-tbar"'));
});

test('content-view switches the view and keeps filters', async () => {
  const ctx = await fixtureCtx({ view: 'posts', plats: ['instagram'] });
  await runAction('content-view', { value: 'calendar' }, ctx);
  assert.equal(ctx.contentFilters.view, 'calendar');
  assert.equal(ctx.contentView, 'calendar');
  assert.deepEqual(ctx.contentFilters.plats, ['instagram']);
});

test('content-view ignores an unknown view', async () => {
  const ctx = await fixtureCtx({ view: 'table' });
  await runAction('content-view', { value: 'nope' }, ctx);
  assert.equal(ctx.contentFilters.view, 'table');
});
