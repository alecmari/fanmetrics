// core/morph.js — 1.9 Plan D, Group 0, Task 3a: the one morph runner for
// kit.morphButton (components/kit/button.js, whose header holds the handler
// contract this module keeps).
//
//   morphAction(words, work) -> handler(target, ctx, type, event)
//       for registerActions. words = { idle, working, done, failed }, all
//       required plain text. work(target, ctx, event) returns a value or a
//       promise: true or { ok: true } is done; a quiet result (isQuietResult)
//       goes back to idle at once with no done face and no failed face;
//       anything else, a throw or a rejection included, is failed (logged,
//       never rethrown). The handler returns the promise of { ok } (or
//       { ok: false, quiet: true }), or null when the press was ignored.
//   isQuietResult(r)   true for { quiet: true } or { canceled: true }: the one
//       test of "nothing happened, and that is not a failure" (decision 48).
//   morphStateOf(key)  'idle' | 'working' | 'done' | 'failed'
//   reapplyMorphs(root) redraws every [data-morph] button under root whose key
//       is not idle, in its job's state.
//   installMorph()     subscribes reapplyMorphs once to the app commit, so a
//       repaint mid-run keeps the state (decision 10).
//
// Markup: kit.morphButton({ label, action, kind, dataAttrs: { 'morph-key': key } }).
// `key` names one job (e.g. 'report-export:acc-mel'); without data-morph-key
// the key is the data-action value. While a key is working, a press on any
// button with that key does nothing. failed stays until the next press; done
// returns to idle after MORPH_DONE_MS. Every write finds the live buttons for
// the key in the document at that moment, never a node held from the press.

import { MORPH_DONE_MS, morphState } from '../components/kit/button.js';
import { nodesFromMarkup } from './markup-nodes.js';
import { onAppCommit, addedMatching } from './commit-hook.js';

const STATES = Object.freeze(['idle', 'working', 'done', 'failed']);

/** key -> { state, words, timer, run } */
const _jobs = new Map();
let _unsub = null;

/** True for a quiet result: { quiet: true } or { canceled: true }. */
export function isQuietResult(r) {
  return !!r && typeof r === 'object' && (r.quiet === true || r.canceled === true);
}

const isDone = (r) => r === true || (!!r && typeof r === 'object' && r.ok === true);

function keyOf(el) {
  if (!el || typeof el.getAttribute !== 'function') return '';
  return el.getAttribute('data-morph-key') || el.getAttribute('data-action') || '';
}

const quote = (s) => String(s).replace(/["\\]/g, '\\$&');

// The live buttons for a key, found now.
function buttonsFor(key) {
  if (typeof document === 'undefined' || !document || typeof document.querySelectorAll !== 'function') return [];
  const keyed = Array.from(document.querySelectorAll(`[data-morph-key="${quote(key)}"]`));
  if (keyed.length) return keyed;
  return Array.from(document.querySelectorAll(`[data-action="${quote(key)}"][data-morph]`))
    .filter((b) => !b.hasAttribute('data-morph-key'));
}

function paint(btn, state, words) {
  if (btn.getAttribute('data-morph') !== state) btn.setAttribute('data-morph', state);
  if (state === 'working') btn.setAttribute('aria-busy', 'true');
  else if (btn.hasAttribute('aria-busy')) btn.removeAttribute('aria-busy');
  for (const n of Array.from(btn.childNodes)) btn.removeChild(n);
  for (const n of nodesFromMarkup(morphState(state, words[state]), btn.ownerDocument || document)) btn.appendChild(n);
}

function paintKey(key, state, words) {
  for (const btn of buttonsFor(key)) {
    try { paint(btn, state, words); } catch (err) {
      if (typeof console !== 'undefined') console.error('[morph] paint failed', err);
    }
  }
}

function checkWords(words) {
  if (!words || typeof words !== 'object') throw new Error('morphAction: words { idle, working, done, failed } are required');
  for (const s of STATES) {
    if (typeof words[s] !== 'string' || !words[s].trim()) throw new Error(`morphAction: words.${s} is required`);
  }
  return Object.freeze({ idle: words.idle, working: words.working, done: words.done, failed: words.failed });
}

/** morphAction(words, work) -> a registerActions handler. See the header. */
export function morphAction(words, work) {
  const w = checkWords(words);
  if (typeof work !== 'function') throw new Error('morphAction: work must be a function');
  return function morphHandler(target, ctx, type, event) {
    if (type && type !== 'click') return null;
    const key = keyOf(target);
    if (!key) return null;
    const prev = _jobs.get(key);
    if (prev && prev.state === 'working') return null;
    if (prev && prev.timer) clearTimeout(prev.timer);
    const job = { state: 'working', words: w, timer: null };
    _jobs.set(key, job);
    paintKey(key, 'working', w);

    let result;
    try {
      result = work(target, ctx, event);
    } catch (err) {
      result = Promise.reject(err);
    }
    return Promise.resolve(result).then(
      (r) => finish(key, job, isDone(r) ? 'done' : isQuietResult(r) ? 'quiet' : 'failed'),
      (err) => {
        if (typeof console !== 'undefined') console.error('[morph] work failed', err);
        return finish(key, job, 'failed');
      },
    );
  };
}

function finish(key, job, outcome) {
  const current = _jobs.get(key) === job;
  if (outcome === 'done') {
    if (current) {
      job.state = 'done';
      paintKey(key, 'done', job.words);
      job.timer = setTimeout(() => {
        if (_jobs.get(key) !== job) return;
        _jobs.delete(key);
        paintKey(key, 'idle', job.words);
      }, MORPH_DONE_MS);
    }
    return { ok: true };
  }
  if (outcome === 'quiet') {
    if (current) {
      _jobs.delete(key);
      paintKey(key, 'idle', job.words);
    }
    return { ok: false, quiet: true };
  }
  if (current) {
    job.state = 'failed';
    paintKey(key, 'failed', job.words);
  }
  return { ok: false };
}

/** The state of one job's key. */
export function morphStateOf(key) {
  const job = _jobs.get(key);
  return job ? job.state : 'idle';
}

function reapplyOne(btn) {
  const job = _jobs.get(keyOf(btn));
  if (!job || job.state === 'idle') return;
  if (btn.getAttribute('data-morph') === job.state) return;
  try { paint(btn, job.state, job.words); } catch (err) {
    if (typeof console !== 'undefined') console.error('[morph] paint failed', err);
  }
}

/** Redraw every [data-morph] button under root whose key is not idle. */
export function reapplyMorphs(root) {
  if (!_jobs.size || !root) return;
  const list = [];
  if (typeof root.matches === 'function' && root.matches('[data-morph]')) list.push(root);
  if (typeof root.querySelectorAll === 'function') list.push(...root.querySelectorAll('[data-morph]'));
  for (const btn of list) reapplyOne(btn);
}

/** Subscribe once to the app commit. Idempotent. */
export function installMorph() {
  if (_unsub) return;
  _unsub = onAppCommit((records) => {
    if (!_jobs.size) return;
    for (const btn of addedMatching(records, '[data-morph]')) reapplyOne(btn);
  });
}

/** Test seam. */
export function __resetMorphForTest() {
  for (const job of _jobs.values()) if (job.timer) clearTimeout(job.timer);
  _jobs.clear();
  if (_unsub) _unsub();
  _unsub = null;
}
