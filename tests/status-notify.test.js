'use strict';

// 1.6 B5 — the red-row Mac notification: once per day per problem key.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const n = require('../electron/menubar/status-notify');

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-status-notify-'));
  return { dir, file: path.join(dir, 'status-notified.json'), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const at = (d, h, m = 0) => new Date(2026, 8, d, h, m, 0, 0).getTime(); // local time, Sep 2026
const P = (key, line = `${key} is red`) => ({ key, line });

function pass(file, problems, nowMs, extra = {}) {
  const posted = [];
  const out = n.runStatusNotifyPass({ problems, storePath: file, nowMs, settings: {}, post: (x) => posted.push(x), ...extra });
  return { out, posted };
}

test('a newly red problem notifies at once, and opens Status when clicked', () => {
  const t = tmp();
  const { out, posted } = pass(t.file, [P('sheets:failed', 'Google Sheets stopped updating')], at(30, 14));
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0], { title: 'Fanmetrics', body: 'Google Sheets stopped updating', route: 'status' });
  assert.deepEqual(out.marked, ['sheets:failed']);
  t.done();
});

test('the same problem does not notify again the same day, however many passes run', () => {
  const t = tmp();
  pass(t.file, [P('disk:low')], at(30, 9, 5));
  for (const h of [9, 12, 15, 18, 23]) assert.equal(pass(t.file, [P('disk:low')], at(30, h, 30)).posted.length, 0, `hour ${h}`);
  t.done();
});

test('the next reminder is the next morning at 09:00, not before', () => {
  const t = tmp();
  pass(t.file, [P('disk:low')], at(30, 14));
  assert.equal(pass(t.file, [P('disk:low')], at(31, 8, 59)).posted.length, 0, '08:59 next day: too early');
  assert.equal(pass(t.file, [P('disk:low')], at(31, 9, 0)).posted.length, 1, '09:00 next day: a reminder');
  assert.equal(pass(t.file, [P('disk:low')], at(31, 15)).posted.length, 0, 'and only one that day');
  t.done();
});

test('a problem that clears and returns the same day is not announced again; another problem is', () => {
  const t = tmp();
  pass(t.file, [P('sheets:failed')], at(30, 10));
  assert.equal(pass(t.file, [], at(30, 11)).posted.length, 0);
  assert.equal(pass(t.file, [P('sheets:failed')], at(30, 12)).posted.length, 0, 'back within the day: throttled');
  assert.equal(pass(t.file, [P('sheets:failed'), P('disk:low')], at(30, 13)).posted.length, 1, 'a different key is its own problem');
  t.done();
});

test('several eligible problems become one banner with "and N more"; every key is marked', () => {
  const t = tmp();
  const { out, posted } = pass(t.file, [P('a', 'First thing'), P('b'), P('c')], at(30, 10));
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body, 'First thing · and 2 more');
  assert.deepEqual(out.marked.sort(), ['a', 'b', 'c']);
  assert.deepEqual(Object.keys(n.loadStatusNotified(t.file)).sort(), ['a', 'b', 'c']);
  t.done();
});

test('the switch: statusNotifyEnabled false posts nothing and marks nothing; absent means ON', () => {
  const t = tmp();
  const off = pass(t.file, [P('disk:low')], at(30, 10), { settings: { statusNotifyEnabled: false } });
  assert.equal(off.posted.length, 0);
  assert.equal(off.out.gated, 'disabled');
  assert.equal(fs.existsSync(t.file), false, 'nothing marked: turning it back on announces what is still red');
  assert.equal(pass(t.file, [P('disk:low')], at(30, 11), { settings: {} }).posted.length, 1, 'default ON');
  t.done();
});

test('cleared problems are forgotten once their reminder window has passed; a failed post still marks', () => {
  const t = tmp();
  pass(t.file, [P('old')], at(30, 10));
  pass(t.file, [], at(31, 10));
  assert.deepEqual(n.loadStatusNotified(t.file), {}, 'forgotten after the window');
  const boom = n.runStatusNotifyPass({ problems: [P('x')], storePath: t.file, nowMs: at(31, 11), settings: {}, post: () => { throw new Error('no'); } });
  assert.deepEqual(boom.marked, ['x']);
  t.done();
});

test('an unreadable or hostile state file is treated as nothing notified; nextReminderMs reports the soonest future reminder', () => {
  const t = tmp();
  fs.writeFileSync(t.file, '{not json');
  assert.deepEqual(n.loadStatusNotified(t.file), {});
  fs.writeFileSync(t.file, JSON.stringify({ version: 1, keys: { a: 'nope', b: at(30, 10), c: 5 } }));
  assert.deepEqual(Object.keys(n.loadStatusNotified(t.file)).sort(), ['b', 'c']);
  const keys = { a: at(30, 10) };
  assert.equal(n.nextReminderMs([P('a')], keys, at(30, 12)), at(31, 9));
  assert.equal(n.nextReminderMs([P('never-announced')], keys, at(30, 12)), null);
  assert.equal(n.nextReminderMs([], keys, at(30, 12)), null);
  t.done();
});

test('menubar wires the status pass behind its own switch, route status, and the electron-only default reader', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'menubar', 'index.js'), 'utf8');
  assert.match(src, /runStatusNotifyPass/);
  assert.match(src, /statusNotifyEnabled !== false/);
  assert.match(src, /process\.versions\.electron/, 'outside Electron the default reader reads nothing');
});
