# Golden Fixture Directory

Each sub-directory here is a **fixture set** for one parser/format combination.
The test harness in `tests/hardening/golden-fixture-framework.test.js` reads
every fixture, runs its parser, and asserts deep-equal against `expected.json`.

## Directory layout

```
fixtures/
  <service-format>/
    input.csv        — a small, real-shaped platform export (or a minimal excerpt)
    expected.json    — the exact JS object the parser must return, committed to git
```

## Current fixtures

| Directory | Parser | What it guards |
|---|---|---|
| `spotify-audience-timeline/` | `parseAudienceTimeline` | Daily follower/listener timeline parsing, numeric type coercions |
| `spotify-songs-alltime/` | `parseSongs` (all-time variant) | Sentinel-zero suppression (saves/listeners → null, not 0) |
| `pandora-artist-metrics/` | `parseArtistMetrics` | JS Date.toString() token parsing, trailing-zero trim |
| `pandora-year/` | `parseYear` | Same-title track aggregation, stream summing, quoted CSV dates |

## How to add a real captured fixture

1. **Collect the raw export** from the platform (CSV file or DOM/JSON blob).
   Trim it to **the smallest excerpt that still exercises the behaviour you care
   about** — 3–10 rows is usually enough. Avoid including real artist names,
   listener counts, or personally identifying data from real accounts unless
   this is your own account.

2. **Create the directory** `tests/hardening/fixtures/<service-format>/` and
   drop `input.csv` (or `input.json` if the parser takes JSON) there.

3. **Generate `expected.json`** by running the parser against your input once
   and capturing the output:

   ```js
   // quick one-liner from repo root:
   node -e "
   const { parseCsvObjects } = require('./electron/csv-import/csv-parse');
   const { parseAudienceTimeline } = require('./electron/csv-import/parsers/spotify');
   const fs = require('fs');
   const rows = parseCsvObjects(fs.readFileSync('tests/hardening/fixtures/spotify-audience-timeline/input.csv','utf8')).rows;
   const out = parseAudienceTimeline(rows, '2026-01-10T12:00:00.000Z');
   console.log(JSON.stringify(out, null, 2));
   "
   ```

   Paste the output into `expected.json`. **Manually verify** the numbers look
   right before committing — this is the value the harness will defend forever.

4. **Wire the fixture into the test file** by adding a `test()` block in
   `golden-fixture-framework.test.js` that calls `loadFixture('<service-format>')`
   and passes the result to the correct parser.  Follow the existing test blocks
   as a template.

5. **Run the harness** and confirm green:
   ```
   ALLOW_LEGACY_COLLECTION=1 node --test tests/hardening/golden-fixture-framework.test.js
   ```

6. **Commit both files** — `input.csv` and `expected.json` — in the same commit.
   The expected output is the contract; it should only change when parser
   behaviour intentionally changes (and the commit message must say so).

## Updating expected.json after an intentional parser change

1. Delete the old `expected.json`.
2. Re-generate it from the updated parser (step 3 above).
3. Verify the diff is exactly what you intended.
4. Commit `expected.json` alongside the parser change.

Never regenerate `expected.json` without reading the diff. A silent numeric
change in expected output is the exact class of scraper drift this framework
exists to catch.

## Adding a capture shaper (JSON input)

Capture shapers under `electron/capture/shapers/` take a different shape:
they receive a JSON API response, not a CSV. For those, replace `input.csv`
with `input.json` and call the shaper's `shape()` + `buildPayload()` methods.
See `tests/sync-import-pandora.test.js` for an example of how to drive a
shaper's state machine with hand-written fixture data.
