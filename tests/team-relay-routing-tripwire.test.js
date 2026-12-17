'use strict';

// STATIC TRIPWIRE — no relay-touching call site in electron/team/controller.js
// may sit outside the sanctioned wrapper set (round-2 review F3).
//
// The defect this exists to make impossible: round 1 enumerated the controller's
// relay sites BY HAND, published a table of twelve, and MISSED FOUR —
// `ownerCreateInvite`, both `ownerListPendingJoins` calls and `ownerApproveJoin`
// had no catch at all, so a relay refusal escaped as a plain Error and reached
// the renderer as `team_internal_error` / "Something went wrong talking to the
// team relay": a null code and a shrug, for a failure the relay had explained
// with a status. A hand-written inventory cannot prevent that — it goes stale
// the moment a call site is added, and it goes stale silently.
//
// So the inventory is DERIVED from the controller's own AST
// (tests/helpers/relay-call-sites.js) and this file fails on any site that is
// neither classified nor explicitly sanctioned. A future unrouted call site
// cannot exist quietly: it fails here, by name and line number.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  deriveRelayCallSites,
  deriveRelayInventory,
  INVENTORY,
  CONTROLLER_PATH,
  CLOUD_SESSION_PATH,
  SANCTIONED_INJECTED_ABSORPTIONS,
} = require('./helpers/relay-call-sites');

// The INVENTORY, not one file. A client that is constructed in one inventoried
// file and used in another keeps its provenance across that boundary, so the
// sites of both files are accounted here in a single derivation. An inventoried
// file that does not exist yet contributes nothing — the derivation is then
// exactly the single-file one.
const derived = deriveRelayInventory();

const FIXTURES = path.resolve(__dirname, 'fixtures', 'relay-tripwire');

// An inventory entry for a fixture file: no sanction claims at all, so a fixture
// site is either routed or it is a finding.
function fixtureEntry(dir, name) {
  return Object.freeze({
    label: `${dir}/${name}.js`,
    path: path.join(FIXTURES, dir, `${name}.js`),
    sanctionedUnrouted: {},
    sanctionedSwallowed: {},
  });
}

function fmt(site) {
  return `  ${site.file}:${site.line}  ${site.verdict.padEnd(10)} ${site.enclosing} → ${site.expr}`;
}

// A synthetic controller, parsed by the real derivation. Used for the
// non-vacuity self-proofs below.
function deriveSynthetic(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-tripwire-'));
  const file = path.join(dir, 'controller.js');
  fs.writeFileSync(file, lines.join('\n'));
  try {
    return deriveRelayCallSites({ filePath: file });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('TRIPWIRE: every relay-touching call site in the controller is routed or sanctioned', () => {
  const unrouted = derived.sites.filter((s) => s.verdict === 'UNROUTED');
  assert.equal(
    unrouted.length,
    0,
    'Relay call sites that neither classify their failure nor sit in a sanctioned wrapper.\n'
    + 'Each one can surface a relay failure to the user wearing whatever code it happens to\n'
    + 'carry — a null `team_internal_error`, or a credential verdict for an outage. Route it\n'
    + 'through `_relayCall(...)` or a catch that calls `_relayOpError` / `_classifyRelayFailure`,\n'
    + 'or add it to SANCTIONED_UNROUTED / SANCTIONED_SWALLOWED with a reason that is true:\n'
    + unrouted.map(fmt).join('\n')
  );
});

test('TRIPWIRE: the derivation is not vacuous — it finds the sites it is meant to guard', () => {
  // A pass that found nothing is not a pass. Pin the floor and the specific
  // sites round 1 missed, so a broken derivation (a rename, a refactor that
  // hides the receiver) cannot read as "all clear".
  // FU-SY-4 collapsed this inventory. The owner/joiner ceremony sites
  // (ownerCreateInvite, ownerApproveJoin, both ownerListPendingJoins,
  // joinerClaimInvite, joinerFetchDek, joinerRegisterPeer, bootstrapOrg,
  // rekeyAfterRevoke) are GONE: electron/team/join.js, org-bootstrap.js and
  // revoke.js were deleted with the legacy device-mesh engine and their entry
  // points now refuse terminally without touching a relay. What is left is the
  // floor below, and it is still a real floor — a broken derivation that finds
  // nothing still fails here.
  assert.ok(derived.sites.length >= 9, `expected the controller to have many relay sites, found ${derived.sites.length}`);

  const byExpr = (needle) => derived.sites.filter((s) => s.expr.includes(needle));
  const REQUIRED = {
    'pushSnapshot(': 1,
    'pullAndMerge(': 1,
    'signInWithPassword(': 1,
  };
  for (const [needle, count] of Object.entries(REQUIRED)) {
    const found = byExpr(needle);
    assert.equal(found.length, count, `expected ${count} derived site(s) for ${needle}, found ${found.length}`);
    for (const site of found) {
      assert.equal(site.verdict, 'ROUTED', `${needle} at controller.js:${site.line} must be ROUTED`);
    }
  }

  // The controller requires NO relay-helper module any more. This is the
  // executable half of the excision at this seam: if './join', './revoke',
  // './org-bootstrap' or './snapshot-sync' ever come back, the derivation picks
  // their exports up automatically and this fails.
  assert.deepEqual(
    derived.relayHelpers,
    [],
    'the controller must require no relay-helper module — the retired ceremony is deleted, not re-homed',
  );

  // The two surviving sites are the injected legacy-transport seam, and they must
  // stay inside `_syncNowInner`, behind its terminal gate. A transport call
  // anywhere else would be a new sync path.
  for (const site of [...byExpr('pushSnapshot('), ...byExpr('pullAndMerge(')]) {
    assert.equal(site.enclosing, '_syncNowInner', 'the transport seam may only be driven from the gated sync cycle');
  }
});

test('TRIPWIRE: the tripwire actually fires — an unrouted site is detected', () => {
  // A guard that has never been seen to fail is a guard nobody has tested. Feed
  // the derivation a synthetic controller carrying one unrouted relay call and
  // assert it is caught, by line.
  const res = deriveSynthetic([
    "'use strict';",
    "const { ownerCreateInvite } = require('./join');",
    'function make() {',
    '  async function routed(supabase) {',
    '    try { return await ownerCreateInvite({ supabase }); }',
    '    catch (err) { throw _relayOpError(err, {}); }',
    '  }',
    '  async function unrouted(supabase) {',
    "    return supabase.from('orgs').select('id');",      // ← the offender
    '  }',
    '  return { routed, unrouted };',
    '}',
    'module.exports = { make };',
  ]);
  const unrouted = res.sites.filter((s) => s.verdict === 'UNROUTED');
  assert.equal(unrouted.length, 1, 'the synthetic unrouted site must be caught');
  assert.equal(unrouted[0].enclosing, 'unrouted');
  assert.equal(unrouted[0].line, 9);
  assert.equal(res.sites.find((s) => s.enclosing === 'routed').verdict, 'ROUTED');
});

// ── ALIAS EVASION (round-3 review F3) ───────────────────────────────────────
//
// The tripwire above passed on a controller it had not fully read. Matching the
// receiver by NAME meant `const client = supabase; client.from('orgs')` produced
// no site at all — not an unrouted one, NONE — so the derivation reported 18
// sites and a clean bill of health while an unrouted relay call sat in the file.
// A rename is not a defence anyone has to think about; it is a typo away.
//
// Each case below is an evasion the derivation must now see through. They are
// the self-proof: if alias resolution regresses, these go red before the real
// controller ever has a chance to drift.
// Each entry pairs the evading form (must be caught UNROUTED) with the SAME
// aliasing routed through the shared classification point (must come back clean),
// so the alias tracking is shown to find the site without merely condemning
// every alias on sight.
const ALIAS_EVASIONS = {
  'const alias of the client': {
    unrouted: [
      '  async function evader(supabase) {',
      '    const client = supabase;',
      "    return client.from('orgs').select('id');",
      '  }',
    ],
    routed: [
      '  async function evader(supabase) {',
      '    const client = supabase;',
      "    try { return await client.from('orgs').select('id'); }",
      '    catch (err) { throw _relayOpError(err, {}); }',
      '  }',
    ],
  },
  'destructured client method': {
    unrouted: [
      '  async function evader(supabase) {',
      '    const { from } = supabase;',
      "    return from('orgs').select('id');",
      '  }',
    ],
    routed: [
      '  async function evader(supabase) {',
      '    const { from } = supabase;',
      "    try { return await from('orgs').select('id'); }",
      '    catch (err) { throw _classifyRelayFailure(err, {}); }',
      '  }',
    ],
  },
  'let + later reassignment': {
    unrouted: [
      '  async function evader(supabase) {',
      '    let client;',
      '    client = supabase;',
      "    return client.rpc('claim_invite', {});",
      '  }',
    ],
    routed: [
      '  async function evader(supabase) {',
      '    let client;',
      '    client = supabase;',
      "    return _relayCall(() => client.rpc('claim_invite', {}), {});",
      '  }',
    ],
  },
  'parameter rebinding through an in-file helper': {
    unrouted: [
      '  async function inner(c) {',
      "    return c.from('orgs').select('id');",
      '  }',
      '  async function evader(supabase) { return inner(supabase); }',
    ],
    routed: [
      '  async function inner(c) {',
      "    try { return await c.from('orgs').select('id'); }",
      '    catch (err) { throw _relayOpError(err, {}); }',
      '  }',
      '  async function evader(supabase) { return inner(supabase); }',
    ],
  },
  'alias of a client factory result': {
    unrouted: [
      '  function _mint() { return deps.supabase; }',
      '  async function evader() {',
      '    const client = _mint();',
      '    const alias = client;',
      "    return alias.from('orgs').select('id');",
      '  }',
    ],
    routed: [
      '  function _mint() { return deps.supabase; }',
      '  async function evader() {',
      '    const client = _mint();',
      '    const alias = client;',
      "    try { return await alias.from('orgs').select('id'); }",
      '    catch (err) { throw _relayOpError(err, {}); }',
      '  }',
    ],
  },
};

for (const [label, forms] of Object.entries(ALIAS_EVASIONS)) {
  test(`TRIPWIRE: alias evasion is seen through — ${label}`, () => {
    const wrap = (body) => deriveSynthetic(["'use strict';", 'function make() {', ...body, '  return { evader };', '}']);

    const res = wrap(forms.unrouted);
    const unrouted = res.sites.filter((s) => s.verdict === 'UNROUTED');
    assert.equal(
      unrouted.length,
      1,
      `${label}: the aliased relay call must appear as UNROUTED, not vanish. `
      + `Derived ${res.sites.length} site(s): ${JSON.stringify(res.sites.map((s) => `${s.enclosing}:${s.line}:${s.verdict}`))}`
    );

    // …and routing the SAME aliased call clears it, so this tracks aliases
    // rather than simply refusing to allow them.
    const routed = wrap(forms.routed);
    assert.equal(routed.sites.length, res.sites.length, `${label}: routing must not change WHICH sites are found`);
    assert.equal(
      routed.sites.filter((s) => s.verdict === 'UNROUTED').length, 0,
      `${label}: once routed, the same site must be clean — got `
      + JSON.stringify(routed.sites.map((s) => `${s.enclosing}:${s.line}:${s.verdict}`))
    );
  });
}

// ── UNRECOGNIZED-BY-DEFAULT (round-1 review of C-1-F1, finding F1) ──────────
//
// The alias tracking above was still an ENUMERATION: four followable forms, and
// silence for everything else. Silence is fail-OPEN. Each case here evaded the
// enumeration completely — `deriveRelayCallSites` returned an EMPTY site list
// for every one of them, so the tripwire certified a file containing an unrouted
// relay call. A list of four forms cannot cover a language; it only covers the
// evasions whoever wrote the list happened to imagine.
//
// So the derivation no longer asks "is this one of the forms I match". It
// accounts for EVERY appearance of a client and demands that its consumption be
// one it recognizes — a call, a tracked binding, an inspection, a discard.
// Anything else is ALIAS_ESCAPE, whether or not anyone anticipated it. These are
// the proof: each must be REPORTED, and none may return an empty list.
const UNRECOGNIZED_FORMS = {
  // The reviewer's two repros.
  'computed-member alias': [
    '  async function evader(supabase) {',
    '    const from = supabase["from"];',
    "    return from('orgs').select('id');",
    '  }',
  ],
  'array destructuring': [
    '  async function evader(supabase) {',
    '    const [client] = [supabase];',
    "    return client.from('orgs').select('id');",
    '  }',
  ],
  // …and the rest of the class the two repros belong to.
  'object-literal storage': [
    '  async function evader(supabase) {',
    '    const bag = { client: supabase };',
    "    return bag.client.from('orgs').select('id');",
    '  }',
  ],
  'argument to an unattributable callee': [
    '  async function evader(supabase) {',
    '    return externalThing(supabase);',
    '  }',
  ],
  'stored on an object property': [
    '  const holder = {};',
    '  async function evader(supabase) { holder.client = supabase; }',
  ],
  'template interpolation': [
    '  async function evader(supabase) { return `${supabase}`; }',
  ],
  'spread through an array': [
    '  async function evader(supabase) { return other(...[supabase]); }',
  ],
  'rest element of a destructure': [
    '  async function evader(supabase) {',
    '    const { auth, ...rest } = supabase;',
    "    return rest.from('orgs');",
    '  }',
  ],
  'returned from a function that is not a client factory': [
    '  async function evader(supabase) { return { client: supabase }; }',
  ],
};

for (const [label, body] of Object.entries(UNRECOGNIZED_FORMS)) {
  test(`TRIPWIRE: an unrecognized use of a client fails CLOSED — ${label}`, () => {
    const res = deriveSynthetic(["'use strict';", 'function make() {', ...body, '  return { evader };', '}']);
    assert.notEqual(
      res.sites.length, 0,
      `${label}: the derivation returned NO sites at all — the client vanished, which is the F1 defect`
    );
    const flagged = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE' || s.verdict === 'UNROUTED');
    assert.ok(
      flagged.length >= 1,
      `${label}: must be reported as ALIAS_ESCAPE or UNROUTED, got `
      + JSON.stringify(res.sites.map((s) => `${s.enclosing}:${s.line}:${s.verdict}`))
    );
  });
}

test('TRIPWIRE: a client minted inline and used without routing is still caught', () => {
  // `createClient(u, k).from('orgs')` never binds the client to a name at all,
  // so every name-based check saw nothing. The call is a call regardless.
  const res = deriveSynthetic([
    "'use strict';",
    "const { createClient } = require('@supabase/supabase-js');",
    'function make() {',
    '  async function evader() {',
    "    return createClient(u, k).from('orgs').select('id');",
    '  }',
    '  return { evader };',
    '}',
  ]);
  const flagged = res.sites.filter((s) => s.verdict === 'UNROUTED' || s.verdict === 'ALIAS_ESCAPE');
  assert.equal(flagged.length, 1, `expected the inline-factory call to be caught, got ${JSON.stringify(res.sites)}`);
  assert.equal(flagged[0].enclosing, 'evader');
});

test('TRIPWIRE: the accounting is total — every client appearance lands in a bucket', () => {
  // The inversion only means anything if it actually inspects every appearance.
  // Pin that the buckets sum to the appearance count and that the file has many.
  const a = derived.accounting;
  assert.ok(a.appearances >= 45, `expected many client appearances in the controller, found ${a.appearances}`);
  assert.equal(
    a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE,
    a.appearances,
    'every accounted appearance must land in exactly one bucket'
  );
  // FU-SY-6 RECONCILIATION. 18 before FU-SY-4, whose ceremony deletion took
  // nine of them and gave the survivors two back (a client handed to the
  // transport seam is accounted at the very call that consumes it) → 11. The
  // S2-P4 cloud-session extraction, which merges in here, adds ONE more: the
  // background-rotation subscriber, a site no code had before. 11 + 1 = 12.
  assert.equal(a.SITE, 12, 'the call sites are the appearances that are CALLS');
  assert.equal(a.ESCAPE, 0);
});

test('TRIPWIRE: a client aliased into a shape the derivation cannot follow fails CLOSED', () => {
  // `holder.client = supabase` puts the client somewhere later reads cannot be
  // attributed to it. Rather than lose the site silently — the exact failure
  // mode F3 named — the derivation reports ALIAS_ESCAPE and this fails.
  const res = deriveSynthetic([
    "'use strict';",
    'function make() {',
    '  const holder = {};',
    '  async function stash(supabase) { holder.client = supabase; }',
    '  return { stash };',
    '}',
  ]);
  const escapes = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
  assert.equal(escapes.length, 1, 'an unfollowable alias must be reported, not dropped');
  assert.equal(escapes[0].enclosing, 'stash');
});

test('TRIPWIRE: the two scope-sensitive recognitions stay exactly as narrow as claimed', () => {
  // The inversion made the real controller trip on three appearances. Two were a
  // NAME collision — `loadHealth` does `const relay = await _probeRelay()`, and
  // `_probeRelay` returns a status snapshot, not a client — and one was a real
  // followable pattern: `_requireOwnerRelay` returns the client inside a named
  // property that every caller destructures straight back out. Both were
  // answered by a rule, not by a sanction, and both rules are pinned here so
  // neither can quietly widen into a blanket pass.
  assert.deepEqual(derived.shadowedNames, ['relay'], 'only `relay` in loadHealth is a non-client rebinding');
  // FU-SY-4: `_requireOwnerRelay` no longer RETURNS the client. With the owner
  // ceremony deleted, its callers perform no relay op, so it was reduced to a
  // pure precondition gate that throws or returns void — and the controller now
  // has no context factory at all. The rule itself is unchanged and still tested
  // against synthetic input by the two tests below; what is pinned here is that
  // the real controller no longer relies on it.
  assert.deepEqual(derived.contextFactories, {});
});

test('TRIPWIRE: a context factory whose result is NOT destructured is not followed', () => {
  // The context-factory rule is conditional: every call must be destructured
  // into tracked names. One call that keeps the object whole and the client is
  // unattributable again — so the return goes back to being an escape.
  const followed = deriveSynthetic([
    "'use strict';",
    'function make() {',
    '  function ctx(supabase) { return { supabase, orgId: 1 }; }',
    '  async function use(sb) {',
    '    const { supabase } = ctx(sb);',
    "    try { return await supabase.from('orgs').select('id'); }",
    '    catch (err) { throw _relayOpError(err, {}); }',
    '  }',
    '  return { use };',
    '}',
  ]);
  assert.equal(followed.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE').length, 0,
    `a cleanly destructured context factory must be followed, got ${JSON.stringify(followed.sites)}`);

  const leaked = deriveSynthetic([
    "'use strict';",
    'function make() {',
    '  function ctx(supabase) { return { supabase, orgId: 1 }; }',
    '  async function use(sb) { return shipItSomewhere(ctx(sb)); }',
    '  return { use };',
    '}',
  ]);
  assert.ok(leaked.sites.some((s) => s.verdict === 'ALIAS_ESCAPE'),
    `a context object passed on whole must escape, got ${JSON.stringify(leaked.sites)}`);
});

test('TRIPWIRE: name shadowing never hides a client that arrives from outside the file', () => {
  // The shadow rule only fires for an initializer the derivation can SEE through
  // — an in-file non-factory call, or a literal. A client from an unreadable
  // source keeps its accounting, so the rule cannot be used as an escape hatch.
  const res = deriveSynthetic([
    "'use strict';",
    'function make() {',
    '  async function evader() {',
    "    const supabase = require('somewhere').getClient();",
    "    return supabase.from('orgs').select('id');",
    '  }',
    '  return { evader };',
    '}',
  ]);
  assert.equal(res.sites.filter((s) => s.verdict === 'UNROUTED').length, 1,
    `an externally-sourced client must still be accounted, got ${JSON.stringify(res.sites)}`);
});

test('TRIPWIRE: a block-local rebinding never shadows a client-valued parameter of the same name', () => {
  // Round-2 review F1. The shadow exemption is FUNCTION-WIDE — it silences every
  // appearance of the name in the function — but the condition granting it looked
  // only at `const name = <client>` / `name = <client>`, ignoring the binding form
  // that most obviously carries a client in: a PARAMETER. So a block-local
  // snapshot in one branch won the whole function and hid a real client call in
  // the sibling branch. The reviewer's two-branch repro derived ZERO sites and
  // ZERO escapes.
  const res = deriveSynthetic([
    "'use strict';",
    'function make() {',
    '  function _snapshot() { return { online: true }; }',
    '  async function talk(client) {',
    '    if (flag) {',
    '      const client = _snapshot();',        // ← plainly not a client…
    '      return client.online;',
    '    }',
    "    return client.from('orgs').select('id');",   // ← …but THIS one is, and is unrouted
    '  }',
    '  async function evader(supabase) { return talk(supabase); }',
    '  return { evader };',
    '}',
  ]);
  assert.notEqual(res.sites.length, 0,
    'the two-branch repro derived NO sites at all — the shadow swallowed the function');
  assert.deepEqual(res.shadowedNames, [],
    'a name with a client-valued parameter binding anywhere in the function may not be shadowed');
  const unrouted = res.sites.filter((s) => s.verdict === 'UNROUTED');
  assert.equal(unrouted.length, 1,
    `the sibling-branch relay call must be caught, got ${JSON.stringify(res.sites.map((s) => `${s.enclosing}:${s.line}:${s.verdict}`))}`);
  assert.equal(unrouted[0].enclosing, 'talk');
  assert.equal(unrouted[0].line, 9);

  // …and the exemption still works when the name really is bound to one thing in
  // the function that shadows it. This is `loadHealth`'s shape exactly: `client`
  // holds a real client ELSEWHERE in the file, but inside `talk` its only binding
  // is a definitely-non-client one, so the reads there stay silent. That false
  // alarm is what the rule exists to prevent, and the fix must not remove it.
  const clean = deriveSynthetic([
    "'use strict';",
    'function make() {',
    '  function _snapshot() { return { online: true }; }',
    '  async function routed(client) {',
    "    try { return await client.from('orgs').select('id'); }",
    '    catch (err) { throw _relayOpError(err, {}); }',
    '  }',
    '  async function talk() {',
    '    const client = _snapshot();',
    '    return client.online;',
    '  }',
    '  async function evader(supabase) { return routed(supabase); }',
    '  return { evader, talk };',
    '}',
  ]);
  assert.deepEqual(clean.shadowedNames, ['client'],
    `a name bound only to a definitely-non-client value still shadows, got ${JSON.stringify(clean.sites)}`);
  assert.equal(clean.sites.filter((s) => s.verdict === 'UNROUTED' || s.verdict === 'ALIAS_ESCAPE').length, 0,
    `the shadowed read must stay clean, got ${JSON.stringify(clean.sites)}`);
});

for (const [loopKind, head] of [
  ['for-of', 'for (client of clients)'],
  ['for-in', 'for (client in clients)'],
]) {
  test(`TRIPWIRE: a bare ${loopKind} write target denies the whole-function shadow exemption`, () => {
    // C-1-F2. ForIn/ForOf bare left-hand sides are write targets in the AST,
    // not VariableDeclarators or AssignmentExpressions. Missing them let the
    // block-local snapshot below shadow the entire function, including a later
    // receiver value supplied by the loop.
    const res = deriveSynthetic([
      "'use strict';",
      'function make() {',
      '  function _snapshot() { return { online: true }; }',
      '  async function routed(client) {',
      "    try { return await client.from('orgs').select('id'); }",
      '    catch (err) { throw _relayOpError(err, {}); }',
      '  }',
      '  async function talk(clients) {',
      '    if (flag) {',
      '      const client = _snapshot();',
      '      return client.online;',
      '    }',
      `    ${head} {`,
      "      return client.from('orgs').select('id');",
      '    }',
      '  }',
      '  async function evader(supabase) { return routed(supabase); }',
      '  return { evader, talk };',
      '}',
    ]);
    assert.deepEqual(res.shadowedNames, [],
      `${loopKind}: a bare loop write can supply a client and therefore may not be shadowed`);
    const unrouted = res.sites.filter((s) => s.verdict === 'UNROUTED');
    assert.equal(unrouted.length, 1,
      `${loopKind}: the relay call must be caught, got ${JSON.stringify(res.sites)}`);
    assert.equal(unrouted[0].enclosing, 'talk');
  });
}

test('TRIPWIRE: a client handed out through a getter is not a client factory', () => {
  // Round-2 review F2. `_localFunctions` used to record a function under its
  // object-literal PROPERTY KEY, so a getter returning a client was admitted as a
  // named client factory: `return client` inside it was absorbed as TRACKED,
  // while the real call went through `.relayClient` — a property path this
  // derivation cannot follow. Zero sites, zero escapes, for a file with an
  // unrouted relay call. Factory standing now requires a DIRECT call on a bare
  // identifier; anything reachable only through a property path escapes.
  const res = deriveSynthetic([
    "'use strict';",
    'function make() {',
    '  function _mint() { return deps.supabase; }',
    '  function ctx() {',
    '    const client = _mint();',
    '    return {',
    '      get relayClient() { return client; },',
    '    };',
    '  }',
    '  async function evader() {',
    '    const bag = ctx();',
    "    return bag.relayClient.from('orgs').select('id');",
    '  }',
    '  return { evader };',
    '}',
  ]);
  assert.notEqual(res.sites.length, 0,
    'the getter repro derived NO sites at all — the client vanished through the property path');
  assert.ok(!res.clientFactories.includes('relayClient'),
    `a getter must never be registered as a client factory, got ${JSON.stringify(res.clientFactories)}`);
  const escapes = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
  assert.equal(escapes.length, 1,
    `the getter's return must be reported, got ${JSON.stringify(res.sites.map((s) => `${s.enclosing}:${s.line}:${s.verdict}`))}`);
  assert.match(escapes[0].reason, /property path/);

  // The same shape as a plain, directly-called function is still followed — the
  // rule condemns the property path, not returning a client.
  const direct = deriveSynthetic([
    "'use strict';",
    'function make() {',
    '  function _mint() { return deps.supabase; }',
    '  async function evader() {',
    '    const sb = _mint();',
    "    try { return await sb.from('orgs').select('id'); }",
    '    catch (err) { throw _relayOpError(err, {}); }',
    '  }',
    '  return { evader };',
    '}',
  ]);
  assert.ok(direct.clientFactories.includes('_mint'), 'a directly-called factory is still recognized');
  assert.equal(direct.sites.filter((s) => s.verdict === 'UNROUTED' || s.verdict === 'ALIAS_ESCAPE').length, 0,
    `the directly-called factory chain must stay clean, got ${JSON.stringify(direct.sites)}`);
});

test('TRIPWIRE: the real controller aliases no client into an unfollowable shape', () => {
  const escapes = derived.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
  assert.equal(
    escapes.length,
    0,
    'A relay client is stashed somewhere this derivation cannot follow, so calls made through it\n'
    + 'cannot be proven routed. Establish the routing by hand (or keep the client in a local\n'
    + 'binding) — a client that escapes into a structure is a client the tripwire cannot guard:\n'
    + escapes.map(fmt).join('\n')
  );
  // And the resolution genuinely ran on the real file: the two module-level
  // caches and the two client factories are DERIVED, not listed.
  // `_cachedRelay` went with the deleted relay-supabase client: `_resolveRelay`
  // has nothing left to construct or memoize (FU-SY-4).
  assert.deepEqual(derived.aliases, ['_cachedSupabase']);
  for (const fn of ['_getSupabase', '_resolveRelay']) {
    assert.ok(derived.clientFactories.includes(fn), `${fn} must be derived as a client factory`);
  }
});

test('TRIPWIRE: every sanctioned wrapper still exists and still swallows', () => {
  // The allow-list is a standing claim, not a permanent pass. If a sanctioned
  // function is renamed or deleted, the entry must go with it — otherwise the
  // list silently protects a name nobody uses while the real site drifts out.
  //
  // Checked PER INVENTORIED FILE: a sanction is a claim about one function in
  // one file, so a name sanctioned in the controller may not silently sanction a
  // same-named function somewhere else.
  const present = INVENTORY.filter((entry) => fs.existsSync(entry.path));
  assert.ok(present.some((e) => e.path === CONTROLLER_PATH), 'the controller must be inventoried');
  const claimsByLabel = new Map();
  for (const entry of present) {
    claimsByLabel.set(entry.label, entry.sanctionedUnrouted);
    const source = fs.readFileSync(entry.path, 'utf8');
    for (const [name, reason] of Object.entries(entry.sanctionedUnrouted)) {
      assert.ok(reason && reason.length > 20, `${name} needs a real justification, not a label`);
      assert.match(
        source,
        new RegExp(`(function|const)\\s+${name}\\b`),
        `${name} is sanctioned but no longer exists in ${entry.label} — drop the entry or fix the name`
      );
    }
    for (const [callee, reason] of Object.entries(entry.sanctionedSwallowed)) {
      assert.ok(reason && reason.length > 20, `${callee} needs a real justification`);
      assert.ok(source.includes(`${callee}(`), `${callee} is sanctioned but no longer called in ${entry.label}`);
    }
  }

  // And each sanctioned function must actually contain a try/catch (or be the
  // pure client factory), so a throw genuinely cannot escape it.
  const sanctionedSites = derived.sites.filter((s) => s.verdict === 'SANCTIONED');
  assert.ok(sanctionedSites.length >= 4, 'the sanctioned wrappers should account for several sites');
  for (const site of sanctionedSites) {
    const claims = claimsByLabel.get(site.file) || {};
    assert.ok(
      Object.prototype.hasOwnProperty.call(claims, site.enclosing),
      `${site.file}:${site.line} claims sanction from a function ${site.enclosing} that its own file does not sanction`
    );
  }
});

test('TRIPWIRE: the derived inventory matches the table published in the ledger', () => {
  // The counts the ledger states, re-derived here so the ledger cannot drift
  // away from the code without a test failing.
  const byVerdict = derived.sites.reduce((acc, s) => {
    acc[s.verdict] = (acc[s.verdict] || 0) + 1;
    return acc;
  }, {});
  // TWO RECONCILIATIONS, COMPOSED (FU-SY-6). Both are subtractions/additions
  // against the same pre-excision, pre-extraction table
  // {ROUTED:12, SANCTIONED:5, SWALLOWED:1} / 18 sites:
  //
  //   FU-SY-4 (this branch) deleted the owner ceremony — invite, join-request
  //   list ×2, approve, claim, fetch DEK, register peer, bootstrap, rekey — and
  //   with it NINE ROUTED sites. ROUTED 12 → 3: signInWithPassword plus the two
  //   gated legacy-transport calls. The five sanctioned wrappers and the one
  //   swallowed heartbeat were untouched.
  //
  //   S2-P4 (the lane) moved the memoized client, the rehydration and the
  //   rotation write-back into electron/cloud/cloud-session.js. SANCTIONED
  //   5 → 6: `_restoreSession → setSession` moved into `restore` (−1 / +1), and
  //   the background-rotation subscriber is a NEW site (+1).
  //
  // The two are disjoint — one deleted ceremony code, the other relocated
  // session code — so the merged table is {ROUTED:3, SANCTIONED:6, SWALLOWED:1}
  // over 10 sites. No site was lost to the merge, and nothing escaped.
  assert.deepEqual(byVerdict, { ROUTED: 3, SANCTIONED: 6, SWALLOWED: 1 });
  assert.equal(derived.sites.length, 10);
  assert.deepEqual(derived.files, ['electron/team/controller.js', 'electron/cloud/cloud-session.js']);
  const owned = derived.sites.filter((s) => s.file === 'electron/cloud/cloud-session.js');
  assert.deepEqual(owned.map((s) => `${s.enclosing}:${s.verdict}`).sort(),
    ['_attachRotationListener:SANCTIONED', 'restore:SANCTIONED']);
});

// ── THE MODULE BOUNDARY (S2-P4) ─────────────────────────────────────────────
//
// The derivation used to read exactly one file, and that made a refactor into a
// second module indistinguishable from a clean bill of health: moving the
// Supabase client's construction out of the controller took `sb` and `supabase`
// into the whole-function shadow exemption and TEN guarded relay call sites
// stopped being seen at all — not reported as unrouted, not reported at all.
// A guard that silently stops guarding when code moves is worse than the defect
// it was built to catch, and it is why the cloud-session extraction was stopped
// rather than attempted.
//
// So the boundary is traced. The tests below use parse-only fixtures under
// tests/fixtures/relay-tripwire/ and pin three things: the trace RECOVERS the
// sites (and is demonstrably what recovers them), an un-routed call in the
// SECOND file trips, and provenance is never granted for an export's NAME.

test('BOUNDARY: a client minted in a second inventoried file keeps its provenance', () => {
  const two = deriveRelayInventory({
    inventory: [fixtureEntry('routed', 'controller'), fixtureEntry('routed', 'cloud-session')],
  });
  assert.deepEqual(two.files, ['routed/controller.js', 'routed/cloud-session.js']);
  assert.equal(two.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE').length, 0,
    `the hand-off across the boundary must be followed, got ${JSON.stringify(two.sites)}`);
  assert.equal(two.sites.filter((s) => s.verdict === 'UNROUTED').length, 0,
    `every fixture site is routed, got ${JSON.stringify(two.sites)}`);

  // The consumer's own relay call survives the move…
  const consumer = two.sites.filter((s) => s.file === 'routed/controller.js' && s.expr.includes("from('orgs')"));
  assert.equal(consumer.length, 1, `the consumer's relay call must still be derived, got ${JSON.stringify(two.sites)}`);
  assert.equal(consumer[0].verdict, 'ROUTED');

  // …and the SECOND file's own relay call is counted, which is what makes it an
  // inventoried file rather than a hole the client disappears into.
  const owned = two.sites.filter((s) => s.file === 'routed/cloud-session.js' && s.expr.includes('setSession('));
  assert.equal(owned.length, 1, `the cloud-session's own relay call must be derived, got ${JSON.stringify(two.sites)}`);
  assert.equal(owned[0].verdict, 'ROUTED');
  assert.equal(owned[0].enclosing, 'restore');

  // The real supabase-js factory, required from its real module, still mints.
  assert.ok(two.clientFactories.includes('createClient'));
});

test('BOUNDARY: the trace is what recovers the sites — the consumer alone loses them', () => {
  // The control for the test above. Derived on its own, the fixture consumer is
  // exactly the fail-open shape the S2-P4 measurement found: `supabase` is bound
  // from a call the derivation can see through and cannot prove is a client, so
  // the whole-function shadow exemption silences it and the relay call vanishes.
  // Without this control the test above proves only that the fixture is clean,
  // not that the boundary tracing is doing the work.
  const alone = deriveRelayCallSites({ filePath: fixtureEntry('routed', 'controller').path });
  assert.ok(alone.shadowedNames.includes('supabase'),
    `single-file, the client name is shadowed — that is the fail-open, got ${JSON.stringify(alone.shadowedNames)}`);
  assert.equal(alone.sites.filter((s) => s.expr.includes("from('orgs')")).length, 0,
    'single-file, the relay call is invisible — this is the regression the inventory removes');
});

test('BOUNDARY: an un-routed relay call in the second inventoried file TRIPS', () => {
  const two = deriveRelayInventory({
    inventory: [fixtureEntry('unrouted', 'controller'), fixtureEntry('unrouted', 'cloud-session')],
  });
  const unrouted = two.sites.filter((s) => s.verdict === 'UNROUTED');
  assert.equal(unrouted.length, 1,
    `the un-routed relay call in the second file must be caught, got ${JSON.stringify(two.sites)}`);
  assert.equal(unrouted[0].file, 'unrouted/cloud-session.js');
  assert.equal(unrouted[0].enclosing, 'restore');
  assert.match(unrouted[0].expr, /setSession\(/);

  // The consumer half is byte-identical to the routed fixture's, so the finding
  // is attributable to the second file and to nothing else.
  const a = fs.readFileSync(fixtureEntry('routed', 'controller').path, 'utf8').split('\n').slice(6).join('\n');
  const b = fs.readFileSync(fixtureEntry('unrouted', 'controller').path, 'utf8').split('\n').slice(6).join('\n');
  assert.equal(a, b, 'the two fixture consumers must differ only in their header comment');
});

test('BOUNDARY: provenance never follows an export NAME — `createClient` from elsewhere mints nothing', () => {
  // The one mechanical way to keep provenance through an extraction was to name
  // the new module's export `createClient`, because the seed set matched on name
  // alone. That is dressing a local module as supabase-js so a static guard
  // mis-attributes it, and it is now impossible: the seed is checked against the
  // RESOLVED module path, and a name that cannot be corroborated is demoted and
  // REPORTED rather than dropped.
  const consumerOnly = deriveRelayInventory({ inventory: [fixtureEntry('name-seed', 'controller')] });
  assert.ok(!consumerOnly.clientFactories.includes('createClient'),
    `a local module named createClient must not mint, got ${JSON.stringify(consumerOnly.clientFactories)}`);
  const escapes = consumerOnly.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
  assert.equal(escapes.length, 1,
    `the uncorroborated factory name must be reported, got ${JSON.stringify(consumerOnly.sites)}`);
  assert.match(escapes[0].reason, /cannot corroborate/);

  // …and INVENTORYING the impostor does not help either: provenance is granted
  // by what the module's code does, never by what its export is called. This
  // fixture's `createClient` returns an object literal, so it proves nothing.
  const bothInventoried = deriveRelayInventory({
    inventory: [fixtureEntry('name-seed', 'controller'), fixtureEntry('name-seed', 'fake-supabase')],
  });
  assert.ok(!bothInventoried.byFile['name-seed/controller.js'].clientFactories.includes('createClient'),
    'inventorying a module does not grant its export provenance by name');
  assert.ok(bothInventoried.sites.some((s) => s.verdict === 'ALIAS_ESCAPE'),
    `the uncorroborated factory name must still be reported, got ${JSON.stringify(bothInventoried.sites)}`);
});

test('BOUNDARY: RENAMING an uncorroborated factory import does not make it disappear', () => {
  // S2-P4 round-1 review F1, as a permanent fixture. `const { createClient: mint }
  // = require('./outside')` was decided against the LOCAL name: `mint` is not a
  // seed, so nothing was demoted, and `mint` was not a factory either, so the
  // client it returns and the `client.from('orgs')` made through it produced
  // sites:[] / appearances:0 / ESCAPE:0 — a clean bill of health for a relay call
  // through a factory of unknown provenance, reachable by one keystroke.
  const renamed = deriveRelayInventory({ inventory: [fixtureEntry('renamed-seed', 'controller')] });
  assert.notEqual(renamed.sites.length, 0,
    'the renamed-import repro derived NO sites at all — the client vanished, which is the F1 defect');
  assert.equal(renamed.accounting.ESCAPE, 1,
    `the uncorroborated factory must be reported, got ${JSON.stringify(renamed.sites)}`);
  const escapes = renamed.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
  assert.equal(escapes.length, 1, `expected exactly one escape, got ${JSON.stringify(renamed.sites)}`);
  assert.equal(escapes[0].enclosing, 'readOrgs');
  assert.match(escapes[0].reason, /cannot corroborate/);
  assert.ok(!renamed.clientFactories.includes('mint'),
    `an uncorroborated alias must not mint, got ${JSON.stringify(renamed.clientFactories)}`);
  assert.equal(renamed.accounting.SITE + renamed.accounting.TRACKED + renamed.accounting.GUARD
    + renamed.accounting.DISCARDED + renamed.accounting.ESCAPE, renamed.accounting.appearances);

  // …and the SAME rename from the real supabase-js keeps its standing, so the
  // rule tracks renames rather than condemning them. Provenance follows the
  // EXPORT KEY and the resolved module path, never the local alias.
  const approved = deriveRelayInventory({ inventory: [fixtureEntry('renamed-seed', 'approved-controller')] });
  assert.ok(approved.clientFactories.includes('mint'),
    `the real factory must mint under its alias, got ${JSON.stringify(approved.clientFactories)}`);
  const call = approved.sites.filter((s) => s.expr.includes("from('orgs')"));
  assert.equal(call.length, 1, `the aliased factory's relay call must be derived, got ${JSON.stringify(approved.sites)}`);
  assert.equal(call[0].verdict, 'ROUTED');
  assert.equal(approved.accounting.ESCAPE, 0, JSON.stringify(approved.sites));
});

test('BOUNDARY: provenance survives a CommonJS RE-EXPORT between inventoried files', () => {
  // S2-P4 round-1 review F2, as a permanent fixture. The export surface was
  // computed from LOCAL functions only, so `const { mint } = require('./provider');
  // module.exports = { mint }` published an EMPTY surface: the provider had proven
  // `mint` structurally, the proxy dropped that proof, and the consumer's relay
  // call vanished with ESCAPE:0. A re-export is the most ordinary refactor there
  // is, and it turned the guard off.
  const inventory = [
    fixtureEntry('re-export', 'provider'),
    fixtureEntry('re-export', 'proxy'),
    fixtureEntry('re-export', 'controller'),
  ];
  const three = deriveRelayInventory({ inventory });
  assert.deepEqual(three.byFile['re-export/provider.js'].exportSurface.clientFactoryExports, ['mint'],
    'the provider proves the factory structurally');
  assert.deepEqual(three.byFile['re-export/proxy.js'].exportSurface.clientFactoryExports, ['mint'],
    'the proxy must carry that proof through the re-export, not drop it');

  const call = three.sites.filter((s) => s.expr.includes("from('orgs')"));
  assert.equal(call.length, 1,
    `the consumer's relay call must be derived two boundaries from the factory, got ${JSON.stringify(three.sites)}`);
  assert.equal(call[0].verdict, 'UNROUTED', 'and it must be CLASSIFIED, not merely counted');
  assert.equal(call[0].file, 're-export/controller.js');
  assert.equal(three.accounting.ESCAPE, 0, JSON.stringify(three.sites));
  assert.equal(three.accounting.SITE + three.accounting.TRACKED + three.accounting.GUARD
    + three.accounting.DISCARDED + three.accounting.ESCAPE, three.accounting.appearances);

  // Routing the same call clears it: the re-exported client is TRACKED, not
  // condemned on sight.
  const routed = deriveRelayInventory({
    inventory: [inventory[0], inventory[1], fixtureEntry('re-export', 'routed-controller')],
  });
  const routedCall = routed.sites.filter((s) => s.expr.includes("from('orgs')"));
  assert.equal(routedCall.length, 1, JSON.stringify(routed.sites));
  assert.equal(routedCall[0].verdict, 'ROUTED');
  assert.equal(routed.sites.filter((s) => s.verdict === 'UNROUTED' || s.verdict === 'ALIAS_ESCAPE').length, 0,
    `the routed twin must come back clean, got ${JSON.stringify(routed.sites)}`);
});

test('BOUNDARY: the merged accounting stays total across every inventoried file', () => {
  // The accounting invariant is what makes "no escapes" mean anything, so it has
  // to survive the merge: the buckets of all files still sum to all appearances.
  const two = deriveRelayInventory({
    inventory: [fixtureEntry('routed', 'controller'), fixtureEntry('routed', 'cloud-session')],
  });
  const a = two.accounting;
  assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances);
  assert.equal(a.ESCAPE, 0);
  const perFile = Object.values(two.byFile);
  assert.equal(perFile.reduce((n, f) => n + f.accounting.appearances, 0), a.appearances);
  assert.equal(perFile.length, 2);
});

// ── THE EXPORT POSITION (S2-P4 round-2 review F2) ───────────────────────────
//
// Round 1 recovered provenance through the OBJECT form of a re-export
// (`module.exports = { mint }`). The export position has more forms than that,
// and every one the derivation did not read published an EMPTY surface in
// silence — `module.exports = require('./provider')`, the plainest forwarding
// re-export there is, derived sites:[] and ESCAPE:0 for a consumer making an
// unrouted relay call through a proven factory two boundaries away.
//
// The rule is now the same one the call sites live under: a form the derivation
// can PROVE carries its provenance, and every other form is a VISIBLE escape.
// The matrix below is the enumeration, and it is checked rather than described.

const FORMS = path.resolve(FIXTURES, 're-export-forms');
const formEntry = (name) => Object.freeze({
  label: `re-export-forms/${name}.js`,
  path: path.join(FORMS, `${name}.js`),
  sanctionedUnrouted: {},
  sanctionedSwallowed: {},
});

test('EXPORTS: whole-module forwarding ADOPTS the target surface — the consumer keeps its site', () => {
  // `module.exports = require('./provider')`. The target is inventoried, so its
  // surface IS the proxy's surface, and the consumer's relay call two boundaries
  // away is derived AND classified rather than dropped.
  const three = deriveRelayInventory({
    inventory: [formEntry('provider'), formEntry('proxy-whole'), formEntry('controller-whole')],
  });
  assert.deepEqual(three.byFile['re-export-forms/provider.js'].exportSurface.clientFactoryExports, ['mint']);
  assert.deepEqual(three.byFile['re-export-forms/proxy-whole.js'].exportSurface.clientFactoryExports, ['mint'],
    'a whole-module forward must adopt the target surface, not publish an empty one');

  const call = three.sites.filter((s) => s.expr.includes("from('orgs')"));
  assert.equal(call.length, 1, `the consumer's relay call must be derived, got ${JSON.stringify(three.sites)}`);
  assert.equal(call[0].verdict, 'UNROUTED', 'and it must be CLASSIFIED, not merely counted');
  assert.equal(call[0].file, 're-export-forms/controller-whole.js');
  assert.equal(three.accounting.ESCAPE, 0, JSON.stringify(three.sites));

  // …and the adoption COMPOSES: two forwards in a row is still one surface.
  const four = deriveRelayInventory({
    inventory: [formEntry('provider'), formEntry('proxy-whole'), formEntry('proxy-hop'), formEntry('controller-hop')],
  });
  assert.deepEqual(four.byFile['re-export-forms/proxy-hop.js'].exportSurface.clientFactoryExports, ['mint']);
  const hopCall = four.sites.filter((s) => s.expr.includes("from('orgs')"));
  assert.equal(hopCall.length, 1, `the two-hop consumer's call must be derived, got ${JSON.stringify(four.sites)}`);
  assert.equal(hopCall[0].verdict, 'UNROUTED');
  assert.equal(four.accounting.ESCAPE, 0, JSON.stringify(four.sites));
});

test('EXPORTS: a whole-module forward of an UN-INVENTORIED module is a visible escape', () => {
  // The same proxy, with the provider left out of the inventory. Nothing is
  // known about what it publishes, and "nothing known" may not read as "nothing
  // there": the forward is reported.
  const two = deriveRelayInventory({
    inventory: [formEntry('proxy-whole'), formEntry('controller-whole')],
  });
  const escapes = two.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
  assert.equal(escapes.length, 1, `the un-corroborated forward must be reported, got ${JSON.stringify(two.sites)}`);
  assert.equal(escapes[0].file, 're-export-forms/proxy-whole.js');
  assert.match(escapes[0].reason, /has not read/);
  assert.deepEqual(two.byFile['re-export-forms/proxy-whole.js'].exportSurface.clientFactoryExports, []);
});

test('EXPORTS: a namespace-local re-export is RESOLVED, not condemned on sight', () => {
  // `const p = require('./provider'); const mint = p.mint; module.exports = { mint }`
  // — the two-step spelling of the named re-export. It is a route the linker can
  // follow, so it carries provenance; the rule condemns what it cannot prove,
  // not every form that is not the shortest one.
  const three = deriveRelayInventory({
    inventory: [formEntry('provider'), formEntry('proxy-namespace'), formEntry('controller-namespace')],
  });
  assert.deepEqual(three.byFile['re-export-forms/proxy-namespace.js'].exportSurface.clientFactoryExports, ['mint']);
  const call = three.sites.filter((s) => s.expr.includes("from('orgs')"));
  assert.equal(call.length, 1, JSON.stringify(three.sites));
  assert.equal(call[0].verdict, 'UNROUTED');
  assert.equal(three.accounting.ESCAPE, 0, JSON.stringify(three.sites));
});

test('EXPORTS: every UNPROVABLE forwarding form yields a visible escape, never a silent drop', () => {
  // The fail-closed half of the matrix. Each proxy below forwards a proven
  // factory through a form the derivation cannot prove; each must publish an
  // EMPTY surface AND report itself, because an empty surface on its own is
  // exactly the silence that turned the guard off.
  const CASES = {
    'proxy-spread': { escapes: 1, reason: /SPREAD/ },
    'proxy-computed': { escapes: 2, reason: /COMPUTED export key/ },
    'proxy-getter': { escapes: 1, reason: /getter/ },
    'proxy-member': { escapes: 1, reason: /MemberExpression/ },
    'proxy-opaque': { escapes: 1, reason: /route this derivation cannot resolve/ },
  };
  for (const [name, expected] of Object.entries(CASES)) {
    const res = deriveRelayInventory({ inventory: [formEntry('provider'), formEntry(name)] });
    const surface = res.byFile[`re-export-forms/${name}.js`].exportSurface;
    assert.deepEqual(surface.clientFactoryExports, [],
      `${name} must not claim a surface it cannot prove`);
    const escapes = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE' && s.file.includes(name));
    assert.equal(escapes.length, expected.escapes,
      `${name} must report ${expected.escapes} escape(s), got ${JSON.stringify(res.sites)}`);
    assert.ok(escapes.some((e) => expected.reason.test(e.reason)),
      `${name} escape reason must name the form, got ${JSON.stringify(escapes.map((e) => e.reason))}`);
    // The accounting invariant holds for the export position too, so an escape
    // here is a counted appearance rather than a number appearing from nowhere.
    const a = res.accounting;
    assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances, name);
  }
});

test('EXPORTS: a hand-built silent-vanish attempt is impossible — it escapes or it is derived', () => {
  // The acceptance bar, run as a search rather than asserted: for every shape
  // below, a proven factory is smuggled to a consumer that makes an unrouted
  // relay call through it. Each one must end EITHER with the call derived and
  // classified (provenance carried) OR with at least one visible escape. The
  // outcome that must not exist is the third one — no site and no escape.
  const PROVIDER = [
    "'use strict';",
    "const { createClient } = require('@supabase/supabase-js');",
    "function mint() { return createClient('https://relay.invalid', 'anon'); }",
    'module.exports = { mint };',
  ].join('\n');
  const CONSUMER = [
    "'use strict';",
    "const { mint } = require('./proxy');",
    'function make() {',
    '  async function readOrgs() {',
    '    const client = mint();',
    "    return client.from('orgs').select('id');",
    '  }',
    '  return { readOrgs };',
    '}',
    'module.exports = { make };',
  ].join('\n');
  const ATTEMPTS = {
    'whole-module forward': "module.exports = require('./provider');",
    'spread': "module.exports = { ...require('./provider') };",
    'computed key': "const p = require('./provider');\nconst k = 'mint';\nmodule.exports = { [k]: p.mint };",
    'conditional module': "const p = require('./provider');\nmodule.exports = 1 ? p : {};",
    'Object.assign': "module.exports = Object.assign({}, require('./provider'));",
    'getter': "const p = require('./provider');\nmodule.exports = { get mint() { return p.mint; } };",
    'member value': "const p = require('./provider');\nmodule.exports = { mint: p.mint };",
    'default export of a bag': "const p = require('./provider');\nconst bag = { mint: p.mint };\nmodule.exports = bag;",
    'called module': "const { mint } = require('./provider')();\nmodule.exports = { mint };",
    'string key': "const { mint } = require('./provider');\nmodule.exports = { 'mint': mint };",
    'exports.k member': "const p = require('./provider');\nexports.mint = p.mint;",
    'two-step namespace': "const p = require('./provider');\nconst mint = p.mint;\nmodule.exports = { mint };",
    'ternary-of-namespaces': "const p = require('./provider');\nconst mint = 1 ? p.mint : p.mint;\nmodule.exports = { mint };",
  };
  const outcomes = {};
  for (const [label, proxy] of Object.entries(ATTEMPTS)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-reexport-'));
    try {
      fs.writeFileSync(path.join(dir, 'provider.js'), `${PROVIDER}\n`);
      fs.writeFileSync(path.join(dir, 'proxy.js'), `'use strict';\n${proxy}\n`);
      fs.writeFileSync(path.join(dir, 'controller.js'), `${CONSUMER}\n`);
      const entry = (name) => Object.freeze({
        label: `${name}.js`, path: path.join(dir, `${name}.js`),
        sanctionedUnrouted: {}, sanctionedSwallowed: {},
      });
      const res = deriveRelayInventory({
        inventory: [entry('provider'), entry('proxy'), entry('controller')],
      });
      const derivedCall = res.sites.filter((s) => s.expr.includes("from('orgs')"));
      const escaped = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
      outcomes[label] = { call: derivedCall.length, escapes: escaped.length };
      assert.ok(derivedCall.length > 0 || escaped.length > 0,
        `${label} VANISHED — no site and no escape, which is the fail-open this rule removes: `
        + JSON.stringify(res.sites));
      for (const site of derivedCall) {
        assert.notEqual(site.verdict, 'ALIAS_ESCAPE');
        assert.equal(site.verdict, 'UNROUTED', `${label}: a derived call must be classified`);
      }
      const a = res.accounting;
      assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances, label);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  // And the search must have covered both outcomes, or it proved only that one
  // of them is reachable.
  const carried = Object.entries(outcomes).filter(([, o]) => o.call > 0 && o.escapes === 0);
  const condemned = Object.entries(outcomes).filter(([, o]) => o.escapes > 0);
  assert.ok(carried.length >= 3, `provenance must survive the provable forms, got ${JSON.stringify(outcomes)}`);
  assert.ok(condemned.length >= 6, `the unprovable forms must be reported, got ${JSON.stringify(outcomes)}`);
});

// ── COMPUTED EXPORT TARGETS (S2-P4-F1, round-3 residual R3-2) ────────────────
//
// The matrix above enumerated export VALUES. It did not enumerate export
// TARGETS, and the derivation's first act on every assignment was to bail out
// when the assignment's left-hand side was computed or was not rooted exactly at
// `module.exports` / `exports`. A bail-out is a SILENT SKIP, which is the one
// disposition this position is not allowed to have: `module['exports'] =
// require('./provider')` published an empty surface and the consumer's relay
// call disappeared with sites:[] and ESCAPE:0 — the same fail-open the round-2
// review closed for whole-module forwarding, reached through a different
// spelling.
//
// The fix is the default inversion rather than three more enumerated forms: an
// assignment ROOTED at `module`/`exports` is an export write, and it either
// resolves to a statically known target (a string-literal key is as static as an
// identifier) or it ESCAPES.

test('EXPORTS: a computed STRING-LITERAL export target is resolved, not skipped — R3-2', () => {
  // `module['exports'] = require('./provider')` is `module.exports = …`. The
  // surface must be adopted and the consumer's call must survive both hops.
  const three = deriveRelayInventory({
    inventory: [formEntry('provider'), formEntry('proxy-computed-whole'), formEntry('controller-computed-whole')],
  });
  assert.deepEqual(three.byFile['re-export-forms/proxy-computed-whole.js'].exportSurface.clientFactoryExports,
    ['mint'], "module['exports'] = require(…) must adopt the target surface, not publish an empty one");
  const call = three.sites.filter((s) => s.expr.includes("from('orgs')"));
  assert.equal(call.length, 1, `the consumer's relay call must be derived, got ${JSON.stringify(three.sites)}`);
  assert.equal(call[0].verdict, 'UNROUTED', 'and it must be CLASSIFIED, not merely counted');
  assert.equal(call[0].file, 're-export-forms/controller-computed-whole.js');
  assert.equal(three.accounting.ESCAPE, 0, JSON.stringify(three.sites));

  // …and the named spelling, `exports['mint'] = mint`.
  const named = deriveRelayInventory({
    inventory: [formEntry('provider'), formEntry('proxy-computed-named'), formEntry('controller-computed-named')],
  });
  assert.deepEqual(named.byFile['re-export-forms/proxy-computed-named.js'].exportSurface.clientFactoryExports,
    ['mint'], "exports['mint'] = mint must publish under its static key");
  const namedCall = named.sites.filter((s) => s.expr.includes("from('orgs')"));
  assert.equal(namedCall.length, 1, `the consumer's relay call must be derived, got ${JSON.stringify(named.sites)}`);
  assert.equal(namedCall[0].verdict, 'UNROUTED');
  assert.equal(named.accounting.ESCAPE, 0, JSON.stringify(named.sites));
});

test('EXPORTS: an export TARGET the derivation cannot prove escapes, it is never skipped — R3-2', () => {
  // The fail-closed half. Every assignment in the fixture publishes off
  // `module`/`exports` through a target that is not statically known, and every
  // one of them used to return early in silence.
  const res = deriveRelayInventory({
    inventory: [formEntry('provider'), formEntry('proxy-computed-target')],
  });
  const surface = res.byFile['re-export-forms/proxy-computed-target.js'].exportSurface;
  assert.deepEqual(surface.clientFactoryExports, [],
    'an unprovable export target may not claim a surface');
  const escapes = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE' && s.file.includes('proxy-computed-target'));
  assert.equal(escapes.length, 3,
    `each unprovable export target must be reported, got ${JSON.stringify(res.sites)}`);
  assert.ok(escapes.every((e) => /export target/i.test(e.reason)),
    `each escape must name the form, got ${JSON.stringify(escapes.map((e) => e.reason))}`);
  const a = res.accounting;
  assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances);
});

test('EXPORTS: a hand-built silent-vanish attempt through a COMPUTED TARGET is impossible — R3-2', () => {
  // The same search the value-matrix runs, aimed at the target position: for
  // every spelling below the consumer's unrouted relay call must either be
  // derived and classified, or at least one escape must be reported. The
  // outcome that must not exist is silence.
  const PROVIDER = [
    "'use strict';",
    "const { createClient } = require('@supabase/supabase-js');",
    "function mint() { return createClient('https://relay.invalid', 'anon'); }",
    'module.exports = { mint };',
  ].join('\n');
  const CONSUMER = [
    "'use strict';",
    "const { mint } = require('./proxy');",
    'function make() {',
    '  async function readOrgs() {',
    '    const client = mint();',
    "    return client.from('orgs').select('id');",
    '  }',
    '  return { readOrgs };',
    '}',
    'module.exports = { make };',
  ].join('\n');
  const ATTEMPTS = {
    'computed module.exports': "module['exports'] = require('./provider');",
    'computed exports key': "const p = require('./provider');\nconst mint = p.mint;\nexports['mint'] = mint;",
    'dynamic exports key': "const p = require('./provider');\nconst k = 'mi' + 'nt';\nexports[k] = p.mint;",
    'dynamic module.exports key': "const p = require('./provider');\nconst k = 'mi' + 'nt';\nmodule.exports[k] = p.mint;",
    'nested export path': "const p = require('./provider');\nmodule.exports.inner = { mint: p.mint };",
    'compound export assignment': "const p = require('./provider');\nmodule.exports.mint ||= p.mint;",
    'computed module.exports member': "const p = require('./provider');\nmodule['exports']['mint'] = p.mint;",
  };
  const outcomes = {};
  for (const [label, proxy] of Object.entries(ATTEMPTS)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-exporttarget-'));
    try {
      fs.writeFileSync(path.join(dir, 'provider.js'), `${PROVIDER}\n`);
      fs.writeFileSync(path.join(dir, 'proxy.js'), `'use strict';\n${proxy}\n`);
      fs.writeFileSync(path.join(dir, 'controller.js'), `${CONSUMER}\n`);
      const entry = (name) => Object.freeze({
        label: `${name}.js`, path: path.join(dir, `${name}.js`),
        sanctionedUnrouted: {}, sanctionedSwallowed: {},
      });
      const res = deriveRelayInventory({
        inventory: [entry('provider'), entry('proxy'), entry('controller')],
      });
      const derivedCall = res.sites.filter((s) => s.expr.includes("from('orgs')"));
      const escaped = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
      outcomes[label] = { call: derivedCall.length, escapes: escaped.length };
      assert.ok(derivedCall.length > 0 || escaped.length > 0,
        `${label} VANISHED — no site and no escape, which is the fail-open this rule removes: `
        + JSON.stringify(res.sites));
      const a = res.accounting;
      assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances, label);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const carried = Object.entries(outcomes).filter(([, o]) => o.call > 0 && o.escapes === 0);
  const condemned = Object.entries(outcomes).filter(([, o]) => o.escapes > 0);
  assert.ok(carried.length >= 2, `provenance must survive the static spellings, got ${JSON.stringify(outcomes)}`);
  assert.ok(condemned.length >= 4, `the unprovable targets must be reported, got ${JSON.stringify(outcomes)}`);
});

// ── MODULE-ROOTED CHAINS (S2-P4-F1, round-4 review of the r1 candidate) ──────
//
// R3-2 inverted the default for the export TARGET, but the predicate that
// decides whether a target IS an export target was still an enumeration of
// spellings: rooted at `exports`, exactly `module.exports`, or reaching through
// a statically-known `module.exports`. A NESTED COMPUTED MODULE TARGET matched
// none of them —
//
//     const p = require('./provider'); const k = 'exports';
//     module[k].mint = p.mint;
//
// — so the predicate answered false and the walker returned BEFORE the
// escape-by-default region: sites:[] and ESCAPE:0, the same silent skip R3-2
// closed for the direct forms, reached one member deeper.
//
// The rule is now stated once, off the chain's ROOT and its FIRST segment: a
// `module`-rooted chain leaves the export surface ONLY when that first segment
// is statically known and is not 'exports'. 'exports', or anything not
// statically known, stays in and reaches a finding.

test('EXPORTS: a NESTED COMPUTED module target reaches a visible escape, never silence — r2', () => {
  const res = deriveRelayInventory({
    inventory: [
      formEntry('provider'),
      formEntry('proxy-computed-module'),
      formEntry('controller-computed-module'),
    ],
  });
  const surface = res.byFile['re-export-forms/proxy-computed-module.js'].exportSurface;
  assert.deepEqual(surface.clientFactoryExports, [],
    'a module-rooted chain with an unknown first segment may not claim a surface');

  const escapes = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE'
    && s.file === 're-export-forms/proxy-computed-module.js');
  assert.equal(escapes.length, 1,
    `module[k].mint = … must be REPORTED, not skipped: ${JSON.stringify(res.sites)}`);
  assert.match(escapes[0].reason, /export target|export path/i,
    `the escape must name the form, got ${escapes[0].reason}`);

  // The consumer two boundaries away is what the silent skip made disappear.
  // Either its call is derived and classified, or the boundary that dropped the
  // proof is reported — the outcome that must not exist is neither.
  const call = res.sites.filter((s) => s.expr.includes("from('orgs')"));
  assert.ok(call.length > 0 || escapes.length > 0,
    `the consumer's relay call VANISHED with no finding: ${JSON.stringify(res.sites)}`);
  const a = res.accounting;
  assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances);
});

test('EXPORTS: module.id / module.paths / module.filename stay OUT of scope — no false escape', () => {
  // The excluded half of the same rule. These are `module`-rooted too, and a
  // predicate that closed the gap by treating every module-rooted chain as an
  // export write would turn them into noise.
  const res = deriveRelayInventory({
    inventory: [formEntry('provider'), formEntry('proxy-module-meta')],
  });
  const escapes = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
  assert.deepEqual(escapes, [],
    `module metadata writes are provably not the export surface: ${JSON.stringify(escapes)}`);
  assert.deepEqual(res.byFile['re-export-forms/proxy-module-meta.js'].exportSurface.clientFactoryExports,
    ['mint'], 'and the real named re-export in the same file must still carry the proof');
});

test('EXPORTS: no module-rooted chain can vanish, whatever the spelling — r2', () => {
  // The same adversarial search as the target matrix, aimed at the ROOT
  // position: every module-rooted proxy below must either publish a surface the
  // consumer's call survives, or report an escape. Silence is the failure.
  const PROVIDER = [
    "'use strict';",
    "const { createClient } = require('@supabase/supabase-js');",
    "function mint() { return createClient('https://relay.invalid', 'anon'); }",
    'module.exports = { mint };',
  ].join('\n');
  const CONSUMER = [
    "'use strict';",
    "const { mint } = require('./proxy');",
    'function make() {',
    '  async function readOrgs() {',
    '    const client = mint();',
    "    return client.from('orgs').select('id');",
    '  }',
    '  return { readOrgs };',
    '}',
    'module.exports = { make };',
  ].join('\n');
  const ATTEMPTS = {
    'const-key module member': "const p = require('./provider');\nconst k = 'exports';\nmodule[k].mint = p.mint;",
    'computed-key module member': "const p = require('./provider');\nconst k = 'ex' + 'ports';\nmodule[k].mint = p.mint;",
    'computed module whole through member': "const p = require('./provider');\nconst k = 'exports';\nmodule[k] = p;",
    'deep computed module path': "const p = require('./provider');\nconst k = 'exports';\nmodule[k].inner.mint = p.mint;",
    'literal module member': "const p = require('./provider');\nmodule['exports']['mint'] = p.mint;",
  };
  const outcomes = {};
  for (const [label, proxy] of Object.entries(ATTEMPTS)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-moduleroot-'));
    try {
      fs.writeFileSync(path.join(dir, 'provider.js'), `${PROVIDER}\n`);
      fs.writeFileSync(path.join(dir, 'proxy.js'), `'use strict';\n${proxy}\n`);
      fs.writeFileSync(path.join(dir, 'controller.js'), `${CONSUMER}\n`);
      const entry = (name) => Object.freeze({
        label: `${name}.js`, path: path.join(dir, `${name}.js`),
        sanctionedUnrouted: {}, sanctionedSwallowed: {},
      });
      const res = deriveRelayInventory({
        inventory: [entry('provider'), entry('proxy'), entry('controller')],
      });
      const derivedCall = res.sites.filter((s) => s.expr.includes("from('orgs')"));
      const escaped = res.sites.filter((s) => s.verdict === 'ALIAS_ESCAPE');
      outcomes[label] = { call: derivedCall.length, escapes: escaped.length };
      assert.ok(derivedCall.length > 0 || escaped.length > 0,
        `${label} VANISHED — no site and no escape: ${JSON.stringify(res.sites)}`);
      const a = res.accounting;
      assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances, label);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const condemned = Object.entries(outcomes).filter(([, o]) => o.escapes > 0);
  assert.ok(condemned.length >= 4,
    `the unprovable module-rooted chains must be reported, got ${JSON.stringify(outcomes)}`);
});

// ── DE-ROUTE MUTANTS ON THE REAL FILES (S2-P4-F1) ───────────────────────────
//
// Everything above proves the derivation on FIXTURES. A fixture proves the rule;
// it does not prove the rule is load-bearing for `electron/team/controller.js`
// and `electron/cloud/cloud-session.js`, which are the only two files this guard
// exists to protect. A green tripwire over the real inventory is consistent with
// two very different worlds — one where every relay call really is routed, and
// one where the derivation quietly stopped seeing them — and the S2-P4 history is
// precisely the second world happening twice.
//
// So the real sources are MUTATED: the routing is taken away and the guard is
// required to go red, in both files, by name and by line.
//
// THE CONTROL IS NOT OPTIONAL. A mutant copy has to live somewhere other than
// `electron/`, and relocation is itself a perturbation: `_resolveRelay` does
// `require('../mesh/relay-supabase')`, which does not resolve beside a temp copy,
// so the relocated controller reports one ALIAS_ESCAPE the real one does not.
// That is the derivation being HONEST about a module it can no longer read — it
// escapes rather than assumes — but it means an absolute assertion on a relocated
// copy would be measuring the relocation. Every claim below is therefore a DELTA
// against an identity-mutated control derived exactly the same way.

const CLOUD_SESSION_LABEL = 'electron/cloud/cloud-session.js';

// Derive the real inventory over relocated copies, each passed through its
// mutator. Labels and sanction claims are carried over unchanged, so a sanction
// keeps applying to the function it names — the mutation is the only variable.
function deriveMutated({ controller = (s) => s, cloudSession = (s) => s } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-mutant-'));
  try {
    const sources = new Map([
      [CONTROLLER_PATH, controller(fs.readFileSync(CONTROLLER_PATH, 'utf8'))],
      [CLOUD_SESSION_PATH, cloudSession(fs.readFileSync(CLOUD_SESSION_PATH, 'utf8'))],
    ]);
    const inventory = INVENTORY.map((entry) => {
      const target = path.join(dir, entry.label);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, sources.get(entry.path));
      return Object.freeze({ ...entry, path: target });
    });
    return deriveRelayInventory({ inventory });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const findingsOf = (res) => res.sites
  .filter((s) => s.verdict === 'UNROUTED' || s.verdict === 'ALIAS_ESCAPE')
  .map((s) => `${s.file}:${s.line} ${s.verdict} ${s.enclosing}`)
  .sort();

// A mutator that only rewrites inside one named inner function, so the rest of
// the file is byte-identical to the control's and the finding is attributable to
// that function and to nothing else. It ASSERTS it changed something: if the
// function is renamed or reshaped upstream, this fails loudly rather than
// degrading into a no-op mutant that "passes".
function within(name, from, to) {
  return (src) => {
    const start = src.indexOf(`async function ${name}(`);
    assert.notEqual(start, -1, `the de-route mutant targets ${name}(), which no longer exists`);
    const end = src.indexOf('\n  async function ', start + 1);
    const body = src.slice(start, end === -1 ? src.length : end);
    assert.ok(body.includes(from), `${name}() no longer contains ${JSON.stringify(from)} to de-route`);
    return src.slice(0, start) + body.replace(from, to) + (end === -1 ? '' : src.slice(end));
  };
}

test('MUTANT: the control is clean — relocation alone hides no relay call', () => {
  const control = deriveMutated();
  assert.equal(control.sites.filter((s) => s.verdict === 'UNROUTED').length, 0,
    `the identity control must be as clean as the real derivation, got ${JSON.stringify(findingsOf(control))}`);
  // Relocation used to cost exactly one thing, and it cost it LOUDLY: the relay
  // module beside the real controller was unreadable beside a copy, so
  // `_resolveRelay`'s client was reported rather than assumed.
  //
  // FU-SY-6: that cost is GONE, and for the right reason — FU-SY-4 deleted
  // `_resolveRelay` along with electron/mesh/relay-supabase.js, so there is no
  // longer a relay module beside the controller to become unreadable. The
  // control is now perfectly clean, and it is pinned as EMPTY so it cannot
  // silently drift into hiding something.
  assert.deepEqual(findingsOf(control), []);
  assert.deepEqual(control.files, ['electron/team/controller.js', CLOUD_SESSION_LABEL]);
  const a = control.accounting;
  assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances);
});

test('MUTANT: de-routing ONE real call site in controller.js trips the tripwire', () => {
  // FU-SY-6 RETARGET. This mutant used to de-route `createInvite`, which reached
  // the relay through the `_relayCall(...)` wrapper. FU-SY-4 deleted the whole
  // owner ceremony, so `createInvite` and `_relayCall` are both gone and the
  // mutant would have been a silent no-op — `within()` asserts against exactly
  // that, and it is why this file failed rather than passing vacuously.
  //
  // It is retargeted at a SURVIVING routed site: `signIn` reaches the relay
  // through `sb.auth.signInWithPassword(...)` and classifies both of its failure
  // arms through `_relayOpError`. Take that classifier away and the call is
  // still made, with the same arguments, and nothing classifies its failure —
  // the identical defect this file exists for, re-injected into the real file.
  const control = new Set(findingsOf(deriveMutated()));
  const mutant = deriveMutated({
    controller: within('signIn', '_relayOpError(', '_notRoutedAtAll('),
  });
  const added = findingsOf(mutant).filter((f) => !control.has(f));
  assert.equal(added.length, 1,
    `de-routing signIn must add exactly one finding, got ${JSON.stringify(added)}`);
  const site = mutant.sites.find((s) => s.verdict === 'UNROUTED');
  assert.ok(site, 'the de-routed site must be UNROUTED, not merely absent');
  assert.equal(site.file, 'electron/team/controller.js');
  assert.equal(site.enclosing, 'signIn');
  assert.match(site.expr, /signInWithPassword\(/);
  const a = mutant.accounting;
  assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances);
});

test('MUTANT: de-routing controller.js WHOLESALE turns every routed site red', () => {
  // The single-site mutant proves one verdict is earned. This proves ALL of them
  // are: rename the routing mechanism itself and every ROUTED site must become a
  // finding. A verdict that survived this would be a verdict granted by something
  // other than routing.
  //
  // FU-SY-6: `_relayCall` is not in the list any more — FU-SY-4 deleted it with
  // the ceremony call sites it wrapped. The two surviving classifiers are, and
  // the count follows the reconciled table: THREE ROUTED sites, not twelve.
  const rename = (src) => {
    for (const name of ['_relayOpError', '_classifyRelayFailure']) {
      assert.ok(new RegExp(`\\b${name}\\b`).test(src), `${name} is gone — the routing mechanism moved`);
    }
    return src
      .replace(/\b_relayOpError\b/g, '_notRelayOpError')
      .replace(/\b_classifyRelayFailure\b/g, '_notClassifyRelayFailure');
  };
  const mutant = deriveMutated({ controller: rename });
  const unrouted = mutant.sites.filter((s) => s.verdict === 'UNROUTED');
  assert.equal(unrouted.length, 3,
    `all three ROUTED sites must go red, got ${JSON.stringify(findingsOf(mutant))}`);
  assert.equal(mutant.sites.filter((s) => s.verdict === 'ROUTED').length, 0);
  // The sanctions are a separate claim and are untouched by this mutation, so
  // they must be exactly as many as before — the mutant is not simply louder.
  assert.equal(mutant.sites.filter((s) => s.verdict === 'SANCTIONED').length, 6);
  assert.equal(mutant.sites.filter((s) => s.verdict === 'SWALLOWED').length, 1);
});

test('MUTANT: removing the sanctioned wrapper in cloud-session.js trips the tripwire', () => {
  // cloud-session's two sites are SANCTIONED — the sanction IS their routing, a
  // standing claim about one named function in one file. Rename the function and
  // the claim no longer covers the call: the site must reappear as UNROUTED, not
  // inherit a sanction by shape and not vanish.
  const control = new Set(findingsOf(deriveMutated()));
  const mutant = deriveMutated({
    cloudSession: (src) => {
      assert.ok(src.includes('async function restore(sb)'), 'restore(sb) no longer exists to de-sanction');
      return src.replace('async function restore(sb)', 'async function restoreUnsanctioned(sb)');
    },
  });
  const added = findingsOf(mutant).filter((f) => !control.has(f));
  // TWO findings, and the second is the point of the boundary tracing: renaming
  // the function also removes `restore` from this module's export surface, so the
  // controller's `_restoreSession` — which calls it — can no longer be proven and
  // is REPORTED. Neither half of a cross-file break is allowed to be silent.
  assert.deepEqual(added, [
    'electron/cloud/cloud-session.js:274 UNROUTED restoreUnsanctioned',
    // FU-SY-6: 735 → 574. The line moved because FU-SY-4 deleted ~160 lines of
    // ceremony ABOVE `_restoreSession`; the FINDING is unchanged — same file,
    // same verdict, same enclosing function.
    // FU-SY-7: 574 → 634. Moved again, same way: the eight-state
    // `IDENTITY_STATE_VERDICTS` table and the `lastIdentityStatus` declaration
    // were added ABOVE `_restoreSession`. Still the same file, verdict and
    // enclosing function — only the coordinate changed.
    // GW-2: 634 → 592. Moved back UP by the same arithmetic: that eight-state
    // table left this file for electron/team/identity-state.js, so the v2 sync
    // driver and this controller read ONE mapping instead of two. Same file,
    // same verdict, same enclosing function; only the coordinate changed.
    // V5 MERGE (2026-08-22): 592 → 598. Same arithmetic a fourth time — the
    // merge's passive for-Artists lane added six lines to
    // `_flattenFreshnessBoard` (`rostered` / `sharedSession` pass-through) some
    // 200 lines ABOVE `_restoreSession`. Same file, same verdict, same
    // enclosing function; only the coordinate changed.
    'electron/team/controller.js:598 ALIAS_ESCAPE _restoreSession',
  ], `de-sanctioning restore must be loud on both sides, got ${JSON.stringify(added)}`);
  const site = mutant.sites.find((s) => s.verdict === 'UNROUTED');
  assert.ok(site, 'the de-sanctioned site must be UNROUTED');
  assert.equal(site.file, CLOUD_SESSION_LABEL);
  assert.equal(site.enclosing, 'restoreUnsanctioned');
  assert.match(site.expr, /setSession\(/);
  const a = mutant.accounting;
  assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances);
});

test('MUTANT: an unrouted relay call ADDED to the real cloud-session.js trips it', () => {
  // The de-sanction mutant removes a claim. This one adds CODE: a brand-new relay
  // call, on the real file's own client binding, inside a function nothing
  // sanctions. It is the drift the tripwire is actually standing guard against —
  // someone adding a relay call to this module next month — and it must be caught
  // in the file where it was added.
  const mutant = deriveMutated({
    cloudSession: (src) => {
      const anchor = '\n  async function restore(sb) {';
      assert.ok(src.includes(anchor), 'the injection anchor moved');
      return src.replace(anchor, [
        '',
        '  async function _driftedIn(sb) {',
        "    return sb.from('orgs').select('id');",
        '  }',
        anchor,
      ].join('\n'));
    },
  });
  const unrouted = mutant.sites.filter((s) => s.verdict === 'UNROUTED');
  assert.equal(unrouted.length, 1, `the added call must be caught, got ${JSON.stringify(findingsOf(mutant))}`);
  assert.equal(unrouted[0].file, CLOUD_SESSION_LABEL);
  assert.equal(unrouted[0].enclosing, '_driftedIn');
  assert.match(unrouted[0].expr, /from\('orgs'\)/);
});

// ── THE INJECTED-PROVIDER RULE (U1 / R7 round-2) ────────────────────────────
//
// The R7 injection taught the linker to follow the RIGHT operand of `||`/`??` at
// a provider binding, and registering that binding as a full provider was a
// fail-OPEN move that the "it can only ADD sites" comment misdescribed.
// Provider registration feeds two directions with opposite polarity:
// `mintsClient` ADDS a client source (fail-closed, keep it) and `acceptsClient`
// ABSORBS a client handed into the method (a grant — and on the injected branch,
// a grant over a method body this derivation never read).
//
// So: an injected provider MINTS but never ABSORBS, and the one grounded
// absorption is sanctioned by exact file + binding + method. The three tests
// below pin each half of that rule against the REAL sources.

// Findings keyed WITHOUT the line number: an injection mutant shifts every line
// below it, so a line-bearing delta would report the control's own escape as
// "added". The claim here is about which function escapes, not where it sits.
const findingKeysOf = (res) => res.sites
  .filter((s) => s.verdict === 'UNROUTED' || s.verdict === 'ALIAS_ESCAPE')
  .map((s) => `${s.file} ${s.verdict} ${s.enclosing}`)
  .sort();

test('MUTANT: an UNSANCTIONED absorption through an injected provider is reported', () => {
  // The counter-example, in the exact shape the R7 binding established: a second
  // `deps.X || <recognized factory>()` provider, and a client handed into one of
  // its methods. Nothing adjudicated this absorption, so the client must NOT
  // disappear into TRACKED — it must be reported. Before the injected-provider
  // rule this mutant was completely silent, which is a previously-loud
  // ALIAS_ESCAPE going quiet for one line of ordinary code.
  const control = new Set(findingKeysOf(deriveMutated()));
  const mutant = deriveMutated({
    controller: (src) => {
      const anchor = '  async function _restoreSession(sb) {';
      assert.ok(src.includes(anchor), 'the injection anchor moved');
      return src.replace(anchor, [
        '  const shadowSink = deps.shadowSink || require("../cloud/cloud-session").createCloudSession({',
        '    secretStore,',
        '    describeConfig: _describeConfig,',
        '  });',
        '',
        '  async function _restoreSession2(sb) {',
        '    await shadowSink.restore(sb);',
        '    return sb;',
        '  }',
        '',
        anchor,
      ].join('\n'));
    },
  });
  const added = findingKeysOf(mutant).filter((f) => !control.has(f));
  assert.deepEqual(added, ['electron/team/controller.js ALIAS_ESCAPE _restoreSession2'],
    `an unsanctioned injected-provider absorption must be loud, got ${JSON.stringify(findingKeysOf(mutant))}`);
  const escape = mutant.sites.find((s) => s.enclosing === '_restoreSession2');
  assert.ok(escape, 'the absorbing call must reach a finding, not vanish');
  assert.equal(escape.verdict, 'ALIAS_ESCAPE');
  const a = mutant.accounting;
  assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances);
});

test('MUTANT: the R7 absorption sanction is EXACT — it names one binding, not a class', () => {
  // `cloudSession.restore(sb)` is sanctioned because THAT instance is built from
  // an inventoried module. The sanction is keyed by file + binding name + method,
  // so the same code under a different binding name is not covered by it. If this
  // ever passes with the rename in place, the sanction has become class-level —
  // which is exactly what the adjudication refused.
  const control = new Set(findingKeysOf(deriveMutated()));
  const mutant = deriveMutated({
    controller: (src) => {
      assert.ok(/\bcloudSession\b/.test(src), 'the cloudSession binding no longer exists to rename');
      return src.replace(/\bcloudSession\b/g, 'renamedSession');
    },
  });
  const added = findingKeysOf(mutant).filter((f) => !control.has(f));
  assert.deepEqual(added, ['electron/team/controller.js ALIAS_ESCAPE _restoreSession'],
    `renaming the sanctioned binding must withdraw the sanction, got ${JSON.stringify(findingKeysOf(mutant))}`);
});

test('MUTANT: an injected provider still MINTS — only absorption was withdrawn', () => {
  // The fix must not be an over-correction. `_getSupabase` returns
  // `cloudSession.getClient()`, and that mint is what makes every `const sb =
  // _getSupabase()` a client in the first place. Losing it would make the whole
  // derivation quieter while looking like a hardening.
  //
  // Proved two ways: the mint standing is still derived on the real file, and
  // REMOVING the injection entirely (leaving the plain factory call) changes
  // nothing at all — so the injected branch costs exactly the absorption grant
  // and no site.
  assert.ok(derived.clientFactories.includes('_getSupabase'),
    `_getSupabase must still be a derived client factory, got ${JSON.stringify(derived.clientFactories)}`);
  assert.equal(derived.sites.filter((s) => s.verdict === 'ROUTED').length, 3);

  const control = deriveMutated();
  const deInjected = deriveMutated({
    controller: (src) => {
      const from = 'const cloudSession = deps.cloudSession || require(';
      assert.ok(src.includes(from), 'the R7 injected binding moved');
      return src.replace(from, 'const cloudSession = require(');
    },
  });
  assert.deepEqual(findingsOf(deInjected), findingsOf(control),
    'removing the injection must change nothing — the mint direction is injection-blind');
  assert.equal(deInjected.sites.filter((s) => s.verdict === 'ROUTED').length,
    control.sites.filter((s) => s.verdict === 'ROUTED').length);
  assert.equal(deInjected.accounting.TRACKED, control.accounting.TRACKED);
});

// ── THE SANCTION IS BOUND TO THE BINDING, NOT TO ITS NAME (U1 re-gate) ──────
//
// The three tests above pin the rule "an injected provider absorbs only what was
// adjudicated". The re-gate then executed the rule and found the ADJUDICATION
// itself was keyed on file + binding NAME + method — and a name is not an
// identity. Two one-line edits took the sanction without being the sanctioned
// binding, and both were completely silent:
//
//   (v1) an INNER-SCOPE `const cloudSession = deps.cloudSession || <factory>()`
//        inside a nested function, absorbing via `.restore()` there.
//   (v2) a SIBLING function with its own `cloudSession` binding — the
//        `shadowSink` counter-example above with nothing changed but the name.
//
// So the sanction now names the binding structurally: its declaring SCOPE PATH
// and its INIT SHAPE, both read off the AST (see SANCTIONED_INJECTED_ABSORPTIONS).
// Same-scope replacement needs no test of its own — `const` cannot be redeclared
// in its own scope, so the only same-scope edit is an edit to the declaration,
// and that is what the init-shape test below covers.
//
// Every test here is a DELTA against the identity control, for the same reason
// the mutants above are, and each one was verified to FAIL against the helper as
// it stood at 57042f54 before this hardening landed.

// The R7 injected declaration, spelled as the mutants below insert it. Sharing
// one literal keeps the evasions honest: they differ from the sanctioned binding
// in SCOPE and in nothing else.
const INJECTED_DECL = (indent) => [
  `${indent}const cloudSession = deps.cloudSession || require("../cloud/cloud-session").createCloudSession({`,
  `${indent}  secretStore,`,
  `${indent}  describeConfig: _describeConfig,`,
  `${indent}});`,
];

// Insert lines immediately before the real `_restoreSession`, which sits at the
// top level of `createTeamController` — the same anchor the `shadowSink`
// counter-example uses, so the inserted code is a sibling of the sanctioned
// binding rather than a stranger somewhere else in the file.
function insertBeforeRestoreSession(lines) {
  return (src) => {
    const anchor = '  async function _restoreSession(sb) {';
    assert.ok(src.includes(anchor), 'the injection anchor moved');
    return src.replace(anchor, [...lines, '', anchor].join('\n'));
  };
}

test('MUTANT: a SIBLING function\'s own `cloudSession` binding is NOT the sanctioned one', () => {
  // Evasion v2, verbatim: the counter-example with `shadowSink` renamed
  // `cloudSession`. It cannot be declared in the sanctioned binding's own scope
  // (const redeclaration is a SyntaxError), so it lives in the sibling function
  // that uses it — a different scope path, therefore a different binding, and
  // the adjudication of the real one says nothing about it.
  const control = new Set(findingKeysOf(deriveMutated()));
  const mutant = deriveMutated({
    controller: insertBeforeRestoreSession([
      '  async function _restoreSessionSibling(sb) {',
      ...INJECTED_DECL('    '),
      '    await cloudSession.restore(sb);',
      '    return sb;',
      '  }',
    ]),
  });
  const added = findingKeysOf(mutant).filter((f) => !control.has(f));
  assert.deepEqual(added, ['electron/team/controller.js ALIAS_ESCAPE _restoreSessionSibling'],
    'a same-named binding in a sibling scope must NOT inherit the sanction, got '
    + JSON.stringify(findingKeysOf(mutant)));
  const escape = mutant.sites.find((s) => s.enclosing === '_restoreSessionSibling');
  assert.ok(escape, 'the absorbing call must reach a finding, not vanish');
  assert.equal(escape.verdict, 'ALIAS_ESCAPE');
  const a = mutant.accounting;
  assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances);
});

test('MUTANT: an INNER-SCOPE `cloudSession` shadow is NOT the sanctioned one', () => {
  // Evasion v1: the same binding one scope deeper still, inside a nested
  // function. Its scope path is three names long where the sanctioned binding's
  // is one, so the name resolves to the shadow at the absorbing call and the
  // shadow is unadjudicated. This is the case a name-keyed table cannot even
  // represent: both bindings are "cloudSession" in "controller.js".
  const control = new Set(findingKeysOf(deriveMutated()));
  const mutant = deriveMutated({
    controller: insertBeforeRestoreSession([
      '  async function _restoreSessionNested(sb) {',
      '    async function _innerRestore(client) {',
      ...INJECTED_DECL('      '),
      '      await cloudSession.restore(client);',
      '      return client;',
      '    }',
      '    return _innerRestore(sb);',
      '  }',
    ]),
  });
  const added = findingKeysOf(mutant).filter((f) => !control.has(f));
  assert.deepEqual(added, ['electron/team/controller.js ALIAS_ESCAPE _innerRestore'],
    'an inner-scope shadow must NOT inherit the sanction, got '
    + JSON.stringify(findingKeysOf(mutant)));
  const escape = mutant.sites.find((s) => s.enclosing === '_innerRestore');
  assert.ok(escape, 'the absorbing call must reach a finding, not vanish');
  assert.equal(escape.verdict, 'ALIAS_ESCAPE');
  const a = mutant.accounting;
  assert.equal(a.SITE + a.TRACKED + a.GUARD + a.DISCARDED + a.ESCAPE, a.appearances);
});

test('MUTANT: the sanction is pinned to the binding\'s INIT SHAPE', () => {
  // Scope alone would still sanction whatever the sanctioned scope happens to
  // bind that name to next month. So the initializer is pinned too, and the REAL
  // site is required to go loud when it changes — this is the one test here that
  // mutates the adjudicated binding itself rather than adding a rival.
  //
  // Two mutations, each changing exactly one field of the recognized
  // `deps.cloudSession || createCloudSession(...)` shape and nothing else — same
  // name, same scope, same factory, same module:
  const control = new Set(findingKeysOf(deriveMutated()));
  const expected = ['electron/team/controller.js ALIAS_ESCAPE _restoreSession'];

  const otherProperty = deriveMutated({
    controller: (src) => {
      const from = 'const cloudSession = deps.cloudSession || require(';
      assert.ok(src.includes(from), 'the R7 injected binding moved');
      return src.replace(from, 'const cloudSession = deps.sharedCloudSession || require(');
    },
  });
  assert.deepEqual(findingKeysOf(otherProperty).filter((f) => !control.has(f)), expected,
    'a different injected deps property is a different binding and must be loud, got '
    + JSON.stringify(findingKeysOf(otherProperty)));

  const otherObject = deriveMutated({
    controller: (src) => {
      const from = 'const cloudSession = deps.cloudSession || require(';
      assert.ok(src.includes(from), 'the R7 injected binding moved');
      return src.replace(from, 'const cloudSession = opts.cloudSession || require(');
    },
  });
  assert.deepEqual(findingKeysOf(otherObject).filter((f) => !control.has(f)), expected,
    'a different injection source object is a different binding and must be loud, got '
    + JSON.stringify(findingKeysOf(otherObject)));

  // And the discrimination is not "any edit is loud": DROPPING the injection
  // leaves an uninjected binding, whose method bodies this derivation reads on
  // the only branch there is, so it absorbs as it always did. That case is
  // pinned by the MINTS test above and must stay quiet here too.
  const deInjected = deriveMutated({
    controller: (src) => src.replace('const cloudSession = deps.cloudSession || require(',
      'const cloudSession = require('),
  });
  assert.deepEqual(findingKeysOf(deInjected).filter((f) => !control.has(f)), [],
    'removing the injection must stay quiet — the pin discriminates shape, not edits');
});

test('MUTANT: the REAL sanctioned absorption is still quiet, and quiet by that entry', () => {
  // The counterpart claim to the four loud ones: the adjudicated binding — the
  // one `cloudSession` declared at the top level of `createTeamController` with
  // the recognized initializer — still absorbs `restore(sb)`, so the real file
  // reports nothing for `_restoreSession`. A hardening that silenced the
  // evasions by silencing everything would fail here.
  for (const [label, res] of [['real', derived], ['control', deriveMutated()]]) {
    const restore = res.sites.filter((s) => s.enclosing === '_restoreSession');
    assert.deepEqual(restore.filter((s) => s.verdict === 'ALIAS_ESCAPE' || s.verdict === 'UNROUTED'), [],
      `${label}: the sanctioned absorption must stay quiet, got ${JSON.stringify(findingKeysOf(res))}`);
  }
  // The sanction table is what makes it quiet, and it is one entry naming one
  // binding — not a class, and no longer a bare name.
  const claims = SANCTIONED_INJECTED_ABSORPTIONS['electron/team/controller.js'];
  assert.equal(claims.length, 1);
  assert.equal(claims[0].binding, 'cloudSession');
  assert.deepEqual([...claims[0].scopePath], ['createTeamController']);
  assert.deepEqual(Object.keys(claims[0].methods), ['restore']);
  assert.equal(claims[0].init.depsObject, 'deps');
  assert.equal(claims[0].init.depsProperty, 'cloudSession');
  assert.equal(claims[0].init.factoryCallee, 'createCloudSession');
  assert.equal(claims[0].init.factoryModuleLabel, CLOUD_SESSION_LABEL);
});
