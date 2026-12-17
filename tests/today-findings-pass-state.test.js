'use strict';

// ---------------------------------------------------------------------------
// THE FIVE FINDINGS CARDS AND MIGRATION 053's THREE-VALUED `passRan`.
//
// THE DEFECT: four of the five findings cards on Today branched their empty
// state on `rows.length` ALONE and printed a sentence that asserted a detector
// pass had RUN:
//
//   notify-findings  "The pass over <artist>'s captures ran and seated no
//                     finding this pass"
//   badge-findings   "The detector pass … ran and badged nothing this pass"
//   quiet-gainers    "The detector pass … ran and no series sustained that for
//                     four weeks this pass"
//   milestones       "The detector pass … ran and no capture pair straddled a
//                     rung this pass"
//
// An empty roster is what BOTH "a pass ran and produced nothing" and "no pass
// has ever run over this account" look like from the rows, so on every real
// workspace that had not captured since the 051/053 merge all four cards
// asserted a pass that had never happened — beside a header pill that, reading
// the stored fact, printed "no findings pass" in the same paint. `digest.js`
// was the one card already reading 053 correctly, and it is the reference.
//
// WHAT IS PINNED, for all five cards and for all three values:
//   passRan true   the card may say the pass RAN and produced nothing
//   passRan false  the card must say NO PASS IS ON RECORD, and must not claim
//                  the pass ran
//   passRan null   the card must claim NEITHER
//   read:false     stays its own state (the unread branch), never folded in
//
// Plus the copy defect live QA read off the Alerts card: `absentHere` used to
// append the surface's stamp AFTER a full stop ("…to fill the card. as of Aug
// 26."), duplicating the stamp the card's own head cluster already renders.
//
// The cards are driven through the REAL board registry and the REAL adapter
// (its cache is seeded through a stubbed `window.api.v2.findings.load`, so the
// read-model payload is normalised by the code that normalises it in
// production) rather than by hand-built view models.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

// 2026-09-30 optimize-16 cleanup: notify-findings, badge-findings and digest
// were cut from Today and deleted; the two findings cards that remain are pinned.
const CARDS = ['quiet-gainers', 'milestones'];

/** The cards whose empty branch was asserting a pass it had not read. */
const REGRESSED = ['quiet-gainers', 'milestones'];

const ACCOUNT = 'acct-pass-state';

let mods = null;
async function load() {
  if (mods) return mods;
  // The widget modules self-register against board.js on import.
  for (const id of CARDS) await import(rendererUrl(`screens/today/widgets/${id}.js`));
  const board = await import(rendererUrl('screens/today/board.js'));
  const workspace = await import(rendererUrl('screens/today/workspace.js'));
  const adapter = await import(rendererUrl('adapters/findings-adapter.js'));
  const absence = await import(rendererUrl('components/absence.js'));
  workspace.setWorkspaces([{ id: ACCOUNT, name: 'Test Artist' }], ACCOUNT);
  mods = { board, workspace, adapter, absence };
  return mods;
}

/**
 * Seed the adapter's workspace cache from a read-model-shaped payload, through
 * the real `loadFindingsVM` — so the VM the cards read is normalised by
 * production code and a producer-shape change fails this file.
 */
async function seed(payload) {
  const { adapter } = await load();
  adapter.resetFindingsCache();
  globalThis.window = { api: { v2: { findings: { load: async () => payload } } } };
  return adapter.loadFindingsVM(ACCOUNT);
}

/** A read roster that is EMPTY, carrying one of the three `passRan` values. */
function emptyRosterPayload(passRan) {
  return {
    accountId: ACCOUNT,
    read: true,
    generation: passRan === true ? 0 : null,
    findingsRoot: passRan === true ? 'a'.repeat(64) : null,
    passRan,
    publishedAt: passRan === true ? '2026-08-26T00:00:00.000Z' : null,
    publishedCount: passRan === true ? 0 : null,
    findings: [],
    counts: { notify: 0, badge: 0, log: 0, undecided: 0 },
  };
}

const ONE_ROW_SIZES = ['1x1', '2x1', 'row'];

/** Render one card at one declared size. */
async function renderCard(id, size, data) {
  const { board } = await load();
  const def = board.getWidget(id);
  assert.ok(def, `${id} must be registered`);
  return def.render(board.defaultCfg(id), { tpl: id, size }, data);
}

/**
 * EVERYTHING A READER CAN ACTUALLY REACH about this card's absent state.
 *
 * `noData` prints its STATEMENT alone at the one-row sizes and, by its own
 * contract, leaves the explanation to the stamp's ⓘ — which renders the card's
 * `note`. Three of these five cards (quiet-gainers, milestones, digest) declare
 * ONLY one-row sizes after B12's prune, so a pin that read `render()` alone at
 * a default size would be asserting against a surface those cards never show.
 * The face at every declared size AND the note are therefore all collected, and
 * the claims are asserted over the union.
 */
async function reachableText(id, vm) {
  const { board } = await load();
  const def = board.getWidget(id);
  const data = await envelopeFor(id, vm);
  const parts = [];
  for (const size of def.sizes || []) parts.push(plain(await renderCard(id, size, data)));
  parts.push(plain(typeof def.note === 'function' ? def.note() : def.note));
  return parts.join(' ');
}

/** Every declared size's FACE, separately — for the "must never say" pins. */
async function everyFace(id, vm) {
  const { board } = await load();
  const def = board.getWidget(id);
  const data = await envelopeFor(id, vm);
  const out = [];
  for (const size of def.sizes || []) {
    out.push({ size, text: plain(await renderCard(id, size, data)) });
  }
  return out;
}

/** The `data` envelope each card's own `load()` produces, from a VM. */
async function envelopeFor(id, vm) {
  const { adapter } = await load();
  const passRan = adapter.passRanOf(vm);
  if (id === 'quiet-gainers') return { read: vm.read, rows: adapter.riserRows(vm), passRan };
  return { read: vm.read, crossings: adapter.crossings(vm), passRan };
}

/** Decode the entity-escaped face text so sentences can be matched plainly. */
function plain(html) {
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── 1 · passRan:false — NO CARD MAY CLAIM A PASS RAN ────────────────────────

test('passRan:false — every findings card says no pass is on record, and none claims one ran', async () => {
  const vm = await seed(emptyRosterPayload(false));
  assert.equal(vm.passRan, false, 'the adapter carries the stored fact through unchanged');

  for (const id of CARDS) {
    const text = await reachableText(id, vm);
    assert.match(text, /no detector pass is on record/i,
      `${id} must name the absence of the PASS, not of the findings`);
    assert.match(text, /has not run/i,
      `${id} must state the distinction explicitly (a pass that has not run)`);
    // AT EVERY SIZE, not merely on the union: a card that asserted the pass ran
    // at one size and denied it at another would be the same contradiction in
    // miniature.
    for (const face of await everyFace(id, vm)) {
      assert.doesNotMatch(face.text, /captures ran/i,
        `${id} asserts a pass that never happened at size ${face.size}`);
    }
  }
});

// ── 2 · passRan:true — "RAN AND FOUND NOTHING" IS A REAL ANSWER ─────────────

test('passRan:true — every findings card reports the measured nothing as a result', async () => {
  const vm = await seed(emptyRosterPayload(true));
  assert.equal(vm.passRan, true);

  for (const id of CARDS) {
    const text = await reachableText(id, vm);
    assert.match(text, /captures ran/i, `${id} must report that the pass ran`);
    assert.doesNotMatch(text, /not recorded on this device/i,
      `${id} knows what happened and must not hedge`);
    assert.doesNotMatch(text, /no detector pass is on record/i,
      `${id} must not deny a publication it was handed`);
  }
});

// ── 3 · passRan:null — NEITHER CLAIM MAY BE MADE ────────────────────────────

test('passRan:null — every findings card claims neither, and never coerces to false', async () => {
  const vm = await seed(emptyRosterPayload(null));
  assert.equal(vm.passRan, null,
    'a producer that does not send the fact yields null, never a fabricated false');

  for (const id of CARDS) {
    const text = await reachableText(id, vm);
    assert.match(text, /not recorded on this device/i,
      `${id} must say the fact itself is unrecorded`);
    assert.doesNotMatch(text, /captures ran/i, `${id} must not claim a pass ran`);
    assert.doesNotMatch(text, /has not run/i, `${id} must not claim a pass has not run`);
  }
});

test('a payload with no passRan field at all reads as null, not as false', async () => {
  const raw = emptyRosterPayload(true);
  delete raw.passRan;
  const vm = await seed(raw);
  assert.equal(vm.passRan, null);

  for (const id of REGRESSED) {
    const text = await reachableText(id, vm);
    assert.match(text, /not recorded on this device/i,
      `${id} must treat a pre-053 producer as unknown, not as "never ran"`);
  }
});

// ── 4 · read:false STAYS ITS OWN STATE ──────────────────────────────────────

test('read:false is the unread state on every card, never folded into a pass claim', async () => {
  const vm = await seed({ read: false, reason: 'read-failed' });
  assert.equal(vm.read, false);
  assert.equal(vm.passRan, null, 'an unread roster knows nothing about whether a pass ran');

  for (const id of CARDS) {
    const text = await reachableText(id, vm);
    assert.match(text, /could not be read|did not answer/i,
      `${id} must render the unread state`);
    assert.doesNotMatch(text, /captures ran/i, `${id} must not claim a pass ran on an unread roster`);
    assert.doesNotMatch(text, /no detector pass is on record/i,
      `${id} must not claim a pass has not run on an unread roster`);
  }
});

// ── 5 · THE THREE STATES ARE THREE DIFFERENT SENTENCES ──────────────────────

test('the three pass states render three DISTINCT sentences on every card', async () => {
  for (const id of CARDS) {
    const seen = new Set();
    for (const value of [true, false, null]) {
      const vm = await seed(emptyRosterPayload(value));
      seen.add(await reachableText(id, vm));
    }
    assert.equal(seen.size, 3,
      `${id} collapses two of the three states into one sentence — which is the defect`);
  }
});

test('every findings card keeps ONE-ROW sizes honest through its note', async () => {
  const { board } = await load();
  for (const id of CARDS) {
    const def = board.getWidget(id);
    const onlyOneRow = (def.sizes || []).every((s) => ONE_ROW_SIZES.includes(s));
    if (!onlyOneRow) continue;
    // At a one-row size `noData` prints the statement alone, so a card with no
    // wider size can only state WHICH empty through its note. A fixed-string
    // note there would make the three-state fix unreachable.
    assert.equal(typeof def.note, 'function',
      `${id} declares only one-row sizes, so its note must branch on the pass state`);
  }
});

// ── 6 · THE SYNCHRONOUS `note()` MEMBERS READ THE SAME FACT ─────────────────
//
// `note()` is handed no envelope (board.js §2b) and falls back to the adapter's
// workspace-keyed cache, so it is a SECOND read of the same fact and had the
// same defect. Only the cards that branch their note on the roster are checked.

test('note() reads the stored fact too, on both remaining cards', async () => {
  const { board } = await load();
  for (const id of CARDS) {
    const def = board.getWidget(id);
    assert.equal(typeof def.note, 'function', `${id}'s note branches and must be a function`);

    await seed(emptyRosterPayload(false));
    assert.match(plain(def.note()), /no detector pass is on record/i,
      `${id}'s note must not claim a pass ran`);

    await seed(emptyRosterPayload(true));
    assert.match(plain(def.note()), /captures ran/i, `${id}'s note must report the pass that ran`);

    await seed(emptyRosterPayload(null));
    assert.match(plain(def.note()), /not recorded on this device/i,
      `${id}'s note must claim neither when the fact is unknown`);
  }
});

// ── 7 · THE ALERTS COPY DEFECT ──────────────────────────────────────────────

test('absentHere no longer appends the stamp the card head already renders', async () => {
  const { absence } = await load();
  const html = absence.absentHere('notify-tier findings', 'The tier is empty.', {
    workspace: 'Test Artist', size: '2x2', stampIso: '2026-08-26',
  });
  const text = plain(html);
  assert.match(text, /no value is invented to fill the card\.$/,
    'the body ends on its own sentence — the head cluster owns the stamp');
  assert.doesNotMatch(text, /fill the card\.\s*as of/i,
    'the run-on live QA read off the Alerts card ("…to fill the card. as of Aug 26.") is gone');
  assert.doesNotMatch(text, /as of/i, 'and no stamp is printed in the body at all');
});

test('absentNote still carries its stamp — it is read away from any head', async () => {
  const { absence } = await load();
  const note = absence.absentNote('notify-tier findings', 'The tier is empty.', {
    stampIso: '2026-08-26',
  });
  assert.match(note, /as of/i,
    'the ⓘ note is read on its own and is the one place the stamp is not a duplicate');
});
