# Testing rules

These rules keep tests pointed at behaviour. A test should go red when the product gets worse, and should not go red just because someone improved it.

## 1. Prefer invariants over pins

Assert the property the code has to keep, not the exact text it prints today.

- **Rendered HTML:** check which rows, cells or cards appear and what they say. Don't count class names. For example, map each table row label to its cells (`{ b: ['Not captured'] }`) instead of writing `(html.match(/Not captured/g)).length, 3`. A count can't tell you which cell went wrong, and a card that was dropped cancels out one that was doubled.
- **Structure:** compare against a value the page itself declares. A grid row should span as many columns as the header has (`role="columnheader"`), not a hand-counted 8.
- **"Stated exactly once"** is a fine invariant when that one statement is the point, such as a denominator or a legend that must not repeat. Say so in the assertion message.
- Pin copy only when the words are the contract: honesty wording, absence wording, or an ARIA name.

## 2. Ratchets use `<=`

A census ratchet, such as the raw-px counts in `tests/v5-design-gate.test.js`, sets its ceiling to the real count and asserts `actual <= CEILING`.

- If someone adds an offender, the test fails.
- If someone removes one, the test passes. When you see the count drop, lower the constant in the same change.
- Never raise a ceiling without an owner ruling, and record the ruling next to the constant.
- Floors work the same way in reverse (`>=`). An example is the minimum number of cases a neighbouring guard file must keep.

Exact-equality ratchets turned every fix elsewhere into a red gate. People then updated the number by hand without looking at why it changed.

## 3. No whole-file hashes of hand-written source

Don't pin the SHA-256 of a `.js`, `.css` or test file that people edit. A digest can't say what changed, so it gets re-pinned on every legitimate edit and catches nothing. (`97-backdrop.css` was re-pinned four times.) Assert the contract the pin stood for:

- a registration roster
- an exported API
- a keyboard trap's behaviour
- a z-index or pointer-events rule

Link to the file that owns the rest.

Hash pins are still right for bytes that must never change, or that must match something generated elsewhere:

- applied SQL migrations (`fu-sy-6-migration-freeze`)
- frozen legacy artifacts (`legacy-mesh-frozen`)
- vendored third-party source (`engine-lab-equivalence`)
- model weights
- a script's own digest check (`platform-migrations-preflight`)

## 4. When you do update an assertion

Leave a one-line dated comment that says why the old assertion no longer held and what the new one proves.
