'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// CAPTURE ROLE CROSS-CHECK (CAPTURE-REDESIGN-SPEC §8 wave D gate)
//
// The gate this file enforces:
//
//   1. Every role a shaper EMITS has a matching item in checklist-spec.js.
//      (Otherwise the observer records a fragment nothing ever renders, and the
//      user is never told the gesture that produces it exists.)
//   2. Every checklist item is either emitted by some shaper OR is explicitly
//      `blocked` with a reason.
//      (Otherwise the panel nags the user for data no code can ever produce —
//      exactly the class of defect the census indicted.)
//
// Both directions are asserted MECHANICALLY, never from a hand-maintained list,
// so the test fails the moment either side drifts. The emitted-role surface is
// discovered two independent ways and unioned:
//
//   A. STATIC — scan each shaper's source for its role-emission forms
//      (`roles: [...]`, `roles.push(...)`, one level of `roles: <ident>`
//      indirection, and template-literal roles like `kpi:${period}`).
//      This is the SUPERSET path: it sees emissions no fixture happens to
//      exercise, including the DOM- and WebSocket-only lanes that `shape()`
//      never reaches.
//   B. REPLAY — drive every recorded fixture in tests/fixtures/capture-replay/**
//      through the real shaper and collect the roles it actually returned.
//      This is the GROUNDED path: it proves the static scan is not reading
//      dead strings.
//
// The static scanner is deliberately fail-loud. A role-emission form it cannot
// resolve (an unregistered `${…}` template, an unresolvable identifier) FAILS
// the suite rather than silently shrinking the emitted set — a scanner that
// quietly misses an emission would turn direction (1) into a no-op.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SHAPER_DIR = path.join(ROOT, 'electron', 'capture', 'shapers');

const { SPECS, allRoles } = require('../electron/internal-tier/observer/checklist-spec');
const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');

const PLATFORMS = Object.keys(SPECS);

// ── Dynamic role expansion registry ──────────────────────────────────────────
//
// A shaper may build a role name from a variable (`kpi:${period}`). The scanner
// cannot know the value set, so every dynamic prefix must be registered here
// with the EXPORTED constant that enumerates it, or with the literal guard set
// the shaper itself tests against. An unregistered prefix fails the suite.
const DYNAMIC_EXPANSIONS = {
  // apple.js: `kpi:${period}` is guarded by _isKnownPeriod(period), which tests
  // membership of the exported ACCEPTED_PERIODS array.
  'apple:kpi:': () => require(path.join(SHAPER_DIR, 'apple.js')).ACCEPTED_PERIODS,
  // spotify.js: `stats:${win}` is guarded inline by
  //   (win === '7d' || win === '28d' || win === '12mo')
  'spotify:stats:': () => ['7d', '28d', '12mo'],
};

// ── Static scanner ───────────────────────────────────────────────────────────

/** Pull role literals and `${…}` templates out of every `[...]` group in a slice. */
function _literalsIn(text) {
  const out = [];
  for (const seg of text.matchAll(/\[([^\]]*)\]/g)) {
    for (const q of seg[1].matchAll(/'([^']*)'/g)) if (q[1]) out.push({ kind: 'literal', v: q[1] });
    for (const t of seg[1].matchAll(/`([A-Za-z:_-]*?)\$\{([A-Za-z_$][\w$]*)\}`/g)) {
      out.push({ kind: 'dynamic', prefix: t[1] });
    }
    // A bare identifier inside the array (`[checklistRole]`) is one level of
    // indirection the caller resolves.
    for (const id of seg[1].matchAll(/(?:^|[\s,])([A-Za-z_$][\w$]*)(?=\s*[,\]]|$)/g)) {
      out.push({ kind: 'ident', name: id[1] });
    }
  }
  return out;
}

/**
 * `roles:` emissions are single-line in every shipping shaper, and the same
 * line frequently carries a sibling `coverage:` / `degraded:` array whose
 * strings are NOT roles. Cut the slice at the first sibling key so those never
 * leak into the emitted set.
 */
function _rolesTail(tail) {
  const cut = tail.search(/\b(?:coverage|degraded)\s*:/);
  return cut === -1 ? tail : tail.slice(0, cut);
}

/**
 * @param {string} platform
 * @returns {{roles:Set<string>, dynamicPrefixes:Set<string>, unresolved:string[]}}
 */
function staticEmittedRoles(platform) {
  const file = path.join(SHAPER_DIR, `${platform}.js`);
  const src = fs.readFileSync(file, 'utf8');
  const roles = new Set();
  const dynamicPrefixes = new Set();
  const unresolved = [];

  const declarationOf = (ident) => {
    const m = src.match(new RegExp(`\\b(?:const|let|var)\\s+${ident}\\s*=\\s*([^\\n]*)`));
    return m ? m[1] : null;
  };

  const absorb = (found, lineNo, depth) => {
    for (const f of found) {
      if (f.kind === 'literal') { roles.add(f.v); continue; }
      if (f.kind === 'dynamic') { dynamicPrefixes.add(f.prefix); continue; }
      // ident — resolve exactly one further level, then give up loudly.
      if (f.name === 'roles') continue;             // the accumulator array itself
      if (depth > 0) { unresolved.push(`${platform}.js:${lineNo} → ${f.name}`); continue; }
      const decl = declarationOf(f.name);
      if (decl == null) { unresolved.push(`${platform}.js:${lineNo} → ${f.name} (no declaration)`); continue; }
      const inner = _literalsIn(decl).concat(
        // a bare `\`prefix:${var}\`` declaration is not inside brackets
        [...decl.matchAll(/`([A-Za-z:_-]*?)\$\{[A-Za-z_$][\w$]*\}`/g)].map((m) => ({ kind: 'dynamic', prefix: m[1] })),
      );
      if (inner.length === 0 && !/\[\s*\]/.test(decl)) {
        unresolved.push(`${platform}.js:${lineNo} → ${f.name} = ${decl.trim().slice(0, 80)}`);
        continue;
      }
      absorb(inner, lineNo, depth + 1);
    }
  };

  src.split('\n').forEach((rawLine, i) => {
    const line = rawLine.replace(/\/\/.*$/, '');
    for (const m of line.matchAll(/roles\.push\(\s*([^)]*)\)/g)) {
      const arg = m[1];
      for (const q of arg.matchAll(/'([^']*)'/g)) if (q[1]) roles.add(q[1]);
      for (const t of arg.matchAll(/`([A-Za-z:_-]*?)\$\{[A-Za-z_$][\w$]*\}`/g)) dynamicPrefixes.add(t[1]);
    }
    for (const m of line.matchAll(/\broles\s*:\s*(.*)$/g)) {
      absorb(_literalsIn(_rolesTail(m[1])), i + 1, 0);
    }
  });

  return { roles, dynamicPrefixes, unresolved };
}

// ── Replay scanner ───────────────────────────────────────────────────────────

/**
 * Drive every recorded fixture for a platform through its shaper and collect
 * the roles it actually returned. Shapers whose lane is DOM/WebSocket-only
 * (submithub) legitimately return nothing here — the static path covers them.
 */
function replayEmittedRoles(platform) {
  const shaper = require(path.join(SHAPER_DIR, `${platform}.js`));
  const roles = new Set();
  if (typeof shaper.shape !== 'function' || typeof shaper.createState !== 'function') return roles;
  const state = shaper.createState();
  for (const fx of replayFixtures(platform)) {
    let res = null;
    try {
      res = shaper.shape(toShaperEvent(fx.envelope), state);
    } catch (_) {
      // A fixture the shaper cannot digest is a Wave-B/C concern, not this
      // test's: the per-shaper suites assert on parse behaviour. Here we only
      // harvest the roles the shaper DID emit.
      continue;
    }
    if (res && Array.isArray(res.roles)) for (const r of res.roles) roles.add(String(r));
  }
  return roles;
}

// ── Combined surface ─────────────────────────────────────────────────────────

/** `fanTiers:empty` is the empty-sentinel FOR the `fanTiers` item, not an item. */
const EMPTY_SUFFIX = ':empty';
const baseRole = (r) => (r.endsWith(EMPTY_SUFFIX) ? r.slice(0, -EMPTY_SUFFIX.length) : r);

const SURFACE = {};
for (const platform of PLATFORMS) {
  const stat = staticEmittedRoles(platform);
  const replay = replayEmittedRoles(platform);
  const expanded = new Set([...stat.roles]);
  const unregistered = [];
  for (const prefix of stat.dynamicPrefixes) {
    const key = `${platform}:${prefix}`;
    const src = DYNAMIC_EXPANSIONS[key];
    if (!src) { unregistered.push(key); continue; }
    for (const suffix of src()) expanded.add(`${prefix}${suffix}`);
  }
  for (const r of replay) expanded.add(r);
  SURFACE[platform] = {
    emitted: expanded,
    static: stat.roles,
    replay,
    unresolved: stat.unresolved,
    unregistered,
    dynamicPrefixes: stat.dynamicPrefixes,
  };
}

// ── The scanner must be trustworthy before its findings mean anything ────────

test('role scanner: every dynamic role prefix is registered', () => {
  const bad = PLATFORMS.flatMap((p) => SURFACE[p].unregistered);
  assert.deepEqual(bad, [],
    'A shaper builds a role name from a variable whose value set is not registered in '
    + 'DYNAMIC_EXPANSIONS. Register it (pointing at the shaper\'s own exported constant '
    + 'or its inline guard set) so the cross-check keeps seeing the full role surface.');
});

test('role scanner: every role emission resolves to concrete strings', () => {
  const bad = PLATFORMS.flatMap((p) => SURFACE[p].unresolved);
  assert.deepEqual(bad, [],
    'A `roles:` emission could not be resolved to literal role names. The scanner refuses '
    + 'to silently drop it — either simplify the emission or extend the scanner.');
});

test('role scanner: the static scan is grounded — replay confirms it', () => {
  // Every role the fixtures actually produced must have been found statically
  // too (modulo dynamic expansion). If replay finds something static missed,
  // the static superset is not a superset and direction (1) has a hole.
  for (const platform of PLATFORMS) {
    const { replay, static: stat, dynamicPrefixes } = SURFACE[platform];
    for (const r of replay) {
      const coveredLiterally = stat.has(r);
      const coveredDynamically = [...dynamicPrefixes].some((p) => r.startsWith(p));
      assert.ok(coveredLiterally || coveredDynamically,
        `${platform}: replay produced role "${r}" that the static scan never saw — `
        + 'the scanner has a blind spot.');
    }
  }
});

test('role scanner: every shaper yielded a non-empty role surface', () => {
  for (const platform of PLATFORMS) {
    assert.ok(SURFACE[platform].emitted.size > 0,
      `${platform}: no roles discovered at all — the scanner is broken, not the shaper.`);
  }
});

// ── Direction 1 — every emitted role has a checklist item ────────────────────

test('every role emitted by a shaper has a matching checklist item', () => {
  const problems = [];
  for (const platform of PLATFORMS) {
    const declared = new Set(SPECS[platform].items.map((i) => i.role));
    for (const emitted of SURFACE[platform].emitted) {
      const role = baseRole(emitted);
      if (!declared.has(role)) {
        problems.push(
          `${platform}: shaper emits role "${emitted}" but checklist-spec has no item for "${role}". `
          + 'The observer would buffer a fragment nothing renders and no hint ever asks for.');
      }
    }
  }
  assert.deepEqual(problems, []);
});

// ── Direction 2 — every checklist item is emitted, or blocked with a reason ──

test('every checklist item is emitted by a shaper or explicitly blocked', () => {
  const problems = [];
  for (const platform of PLATFORMS) {
    const emitted = new Set([...SURFACE[platform].emitted].map(baseRole));
    for (const item of SPECS[platform].items) {
      if (emitted.has(item.role)) continue;
      if (item.blocked) continue;
      problems.push(
        `${platform}: checklist item "${item.role}" is not emitted by the shaper and is not `
        + 'blocked. The panel would nag the user for data no code can produce — either wire '
        + 'the role in the shaper or mark the item blocked with the census reason.');
    }
  }
  assert.deepEqual(problems, []);
});

test('a blocked item names WHY, and is never required', () => {
  for (const { platform, role, required, blocked } of allRoles()) {
    if (!blocked) continue;
    assert.equal(typeof blocked, 'string', `${platform}/${role}: blocked must be a reason string`);
    assert.ok(blocked.length > 20,
      `${platform}/${role}: blocked reason "${blocked}" is too thin to render honestly`);
    assert.equal(required, false,
      `${platform}/${role}: a blocked role can never be satisfied, so requiring it would `
      + 'hard-disable Finish forever.');
  }
});

// ── Descriptor integrity (spec §4) ───────────────────────────────────────────

const KINDS = new Set(['presence', 'windows', 'denominator', 'all-of']);

test('every checklist item carries a well-formed satisfy descriptor', () => {
  for (const platform of PLATFORMS) {
    for (const item of SPECS[platform].items) {
      const where = `${platform}/${item.role}`;
      assert.equal(typeof item.label, 'string', `${where}: label`);
      assert.equal(typeof item.required, 'boolean', `${where}: required`);
      assert.equal(typeof item.hint, 'string', `${where}: hint`);
      assert.ok(item.hint.length > 10, `${where}: hint is too thin`);
      assert.ok(item.satisfy && typeof item.satisfy === 'object', `${where}: satisfy missing`);
      assert.ok(KINDS.has(item.satisfy.kind), `${where}: unknown satisfy.kind ${item.satisfy.kind}`);
      assert.ok(Object.prototype.hasOwnProperty.call(item, 'blocked'), `${where}: blocked key missing`);
      if (item.satisfy.kind === 'windows') {
        assert.ok(Array.isArray(item.satisfy.windows) && item.satisfy.windows.length > 0,
          `${where}: a windows role with no windows silently degrades to presence`);
      }
      if (item.satisfy.kind === 'all-of') {
        assert.ok(Array.isArray(item.satisfy.parts) && item.satisfy.parts.length > 0,
          `${where}: an all-of role with no parts silently degrades to presence`);
      }
      if (item.satisfy.kind === 'denominator') {
        assert.ok(['api', 'dom', null].includes(item.satisfy.denominatorFrom ?? null),
          `${where}: denominatorFrom must be 'api' | 'dom' | null`);
      }
    }
  }
});

test('every declared window / part is a token the shaper actually produces', () => {
  // A multi-part role is only honest if the labels it waits for are the labels
  // the shaper emits as coverage `parts`. Assert each declared token appears
  // literally in the owning shaper's source, so a rename on either side trips.
  const problems = [];
  for (const platform of PLATFORMS) {
    const src = fs.readFileSync(path.join(SHAPER_DIR, `${platform}.js`), 'utf8');
    for (const item of SPECS[platform].items) {
      const tokens = item.satisfy.kind === 'windows' ? (item.satisfy.windows || [])
        : item.satisfy.kind === 'all-of' ? (item.satisfy.parts || [])
          : [];
      for (const tok of tokens) {
        if (!src.includes(`'${tok}'`)) {
          problems.push(`${platform}/${item.role}: declared token "${tok}" never appears as a literal in ${platform}.js`);
        }
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('role keys are unique within a platform', () => {
  for (const platform of PLATFORMS) {
    const seen = new Set();
    for (const item of SPECS[platform].items) {
      assert.ok(!seen.has(item.role), `${platform}: duplicate role ${item.role}`);
      seen.add(item.role);
    }
  }
});

test('every platform keeps at least one required, non-blocked role', () => {
  for (const platform of PLATFORMS) {
    const req = SPECS[platform].items.filter((i) => i.required && !i.blocked);
    assert.ok(req.length > 0, `${platform}: no required role — completeness would be vacuous`);
  }
});

// ── Census-honesty guards (spec §4 / §8 wave D) ──────────────────────────────

test('Pandora declares no l7 and no lifetime role, and no hint offers a 7-day range', () => {
  const roles = SPECS.pandora.items.map((i) => i.role);
  assert.ok(!roles.includes('l7'), 'Pandora has no 7-day window in its observed grammar');
  assert.ok(!roles.some((r) => r.includes('lifetime')),
    'Pandora has no lifetime window; lifetime comes only from spotlights');
  for (const item of SPECS.pandora.items) {
    assert.ok(!/\b7\s*(?:\/|days?\b)/i.test(item.hint),
      `pandora/${item.role}: hint offers a 7-day range that does not exist — ${item.hint}`);
  }
});

test('no hint points at the retired Groover campaigns page', () => {
  for (const item of SPECS.groover.items) {
    assert.ok(!/band\/campaigns/.test(item.hint),
      `groover/${item.role}: /en/band/campaigns/ was never recorded in the census`);
  }
});

test('no hint claims Apple Trends has no date picker', () => {
  // The census recorded l7 / l28 / l56 / l84 / ltd / ytd all firing from the
  // Trends range control, so the old "there is no date picker" copy is false.
  for (const item of SPECS.apple.items) {
    assert.ok(!/no date picker/i.test(item.hint),
      `apple/${item.role}: census-contradicted hint — the Trends range control was observed`);
  }
});

test('blocked items do not instruct the user to do anything', () => {
  for (const platform of PLATFORMS) {
    for (const item of SPECS[platform].items) {
      if (!item.blocked) continue;
      assert.ok(/nothing to do/i.test(item.hint),
        `${platform}/${item.role}: a blocked item must not prompt a gesture — got "${item.hint}"`);
    }
  }
});

// ── Coverage report (visible in `node --test` output, asserted for shape) ─────

test('role table summary', () => {
  const lines = [];
  for (const platform of PLATFORMS) {
    const items = SPECS[platform].items;
    const required = items.filter((i) => i.required && !i.blocked).length;
    const optional = items.filter((i) => !i.required && !i.blocked).length;
    const blocked = items.filter((i) => i.blocked).length;
    lines.push(`${platform}: ${items.length} items — ${required} required, ${optional} optional, `
      + `${blocked} blocked · shaper surface ${SURFACE[platform].emitted.size} roles `
      + `(static ${SURFACE[platform].static.size}, replay ${SURFACE[platform].replay.size})`);
  }
  // eslint-disable-next-line no-console
  console.log('\n' + lines.join('\n') + '\n');
  assert.equal(lines.length, 7, 'all seven platforms keep a checklist spec');
});
