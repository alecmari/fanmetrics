# relay-tripwire fixtures

Parse-only fixtures for `tests/team-relay-routing-tripwire.test.js`. They are read
by `tests/helpers/relay-call-sites.js` as ASTs and are never required, executed or
linted — identifiers such as `_relayOpError` are deliberately unresolved, because
only the shape of the code matters.

| directory | what it proves |
|---|---|
| `routed/` | a client minted in an inventoried `cloud-session` keeps its provenance in the consumer, and the cloud-session's own routed relay site is counted |
| `unrouted/` | an un-routed relay call inside the inventoried `cloud-session` TRIPS the tripwire |
| `name-seed/` | an export merely NAMED `createClient` acquires no provenance — inventoried or not |
| `renamed-seed/` | RENAMING a factory import decides nothing: an uncorroborated origin is still demoted and reported (`controller.js`), and the real supabase-js factory still mints under its alias (`approved-controller.js`) |
| `re-export/` | provenance survives a CommonJS re-export between inventoried files — the consumer two boundaries away still has its relay call derived and classified |
| `re-export-forms/` | the rest of the export position (S2-P4 round-2 review F2): whole-module forwarding and namespace-local re-exports ADOPT the target surface and compose across hops, while spread, computed keys, conditionals, getters, member values and bindings from an unresolvable route each yield a VISIBLE escape instead of an empty surface |
