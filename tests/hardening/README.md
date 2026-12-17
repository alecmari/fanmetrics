# Hardening harnesses (Phase 3 — the "proving ground")

Executable proof that Fanmetrics is accurate, consistent, and resilient — the layer that turns the read-only audit backlogs (`docs/handoffs/HARDENING-BACKLOG.md`, `PHASE2-DEEP-BACKLOG.md`) into tests that fail when the bug is present and go green when it's fixed.

## Running

```
npm run test:harden        # runs tests/hardening/*.test.js only
```

These are **intentionally separate from `npm test`** (the main green gate keys off `tests/*.test.js`, not this subdirectory) so the executable-backlog tests below can be RED without breaking CI.

## Green vs. red convention

- **GREEN** — an invariant that already holds; a guard against regression.
- **RED (expected)** — an "executable backlog" test: it asserts the *correct* behavior, fails on the assertion (not on an import/setup error), and names the open issue id (e.g. `HARD-001`, `DEEP-006`) it pins. When the fix lands, it goes green. Each red test has a comment: `// EXECUTABLE BACKLOG: <id> — <one line>`.

A run is "healthy" when every test either passes or fails *for its documented reason*. The ship goal is all-green; at that point these can be folded into the main `npm test` gate.

## Conventions

- `node:test` + `node:assert/strict`, hermetic temp-DB per file (electron stub + `bootstrap()` against a throwaway path — never the user's real DB).
- Relative requires from this dir: `../../electron/...` and `../helpers/concurrency`.
- One `TEST_BASE` temp dir per file; `closeDatabase()` before each `freshDb()`.

## Files
See each `*.test.js` header for the audit ids it covers.
