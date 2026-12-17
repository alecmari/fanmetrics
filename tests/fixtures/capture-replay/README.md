# Capture replay fixtures

Recorded, trimmed HTTP responses from streaming dashboards (Spotify for
Artists, Apple Music for Artists, Amazon Music for Artists, Pandora AMP), used
to test the capture shapers in `electron/capture/shapers/`.

Identity is scrubbed: credentials, emails, people's names, artist names and
song titles are stand-ins. Numbers and dates are left as recorded so the
shapers are tested against real response shapes.

Don't hand-edit a fixture to make a test pass. If a shaper disagrees with a
fixture, the shaper is the thing under test.

Load fixtures through `tests/helpers/capture-replay-fixtures.js`.
