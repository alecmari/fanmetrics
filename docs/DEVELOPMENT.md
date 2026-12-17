# Development guide

How to run, test, build and find your way around Fanmetrics. For keys, switches and per-platform setup see [CONFIGURATION.md](CONFIGURATION.md). For the optional team backend see [TEAM-SYNC.md](TEAM-SYNC.md).

## Prerequisites

| Need | Version | Why |
|---|---|---|
| Node | 24.18.1 or newer in the 24 line (`.nvmrc`) | The app stores data with Node's built-in `node:sqlite`. The test runner refuses other major versions because Node 25 changes behaviour the tests depend on. |
| npm | 11.16 or newer in the 11 line | Pinned in `package.json` `engines`. |
| macOS | Apple silicon preferred | Main target. Windows builds exist and get less testing. There is no Linux build target. |
| Python 3.9+ | Optional | Only for the Creative Analysis feature and for packaging a macOS build. |
| A system word list at `/usr/share/dict/words` | Present on macOS | The app uses it to tell city names from ordinary words in fan comments. Without it (Windows, minimal Linux) the app asks you to confirm one-word place names instead, and a few place tests fail. On Debian or Ubuntu: `sudo apt-get install wamerican`. |

`npm install` downloads the Electron binary and the `node-llama-cpp` package (used only as a model downloader). It does **not** download a browser. The first time a feature needs one, the app installs Chromium into its own data folder.

## Everyday commands

| Command | What it does |
|---|---|
| `npm run demo` | Generates made-up artists into `.demo-data/` and opens the app on them, with updates off. Sizes: `indie`, `mid` (default), `agency`, `edge`, `empty`, e.g. `npm run demo -- agency`. |
| `npm start` | Runs the app from source on your real data folder. |
| `npm run start:internal` | Same, with update checks off. |
| `npm test` | CSS check, then the full `node:test` suite (about 23,000 tests, several minutes). |
| `npm run test:harden` | Extra hardening tests kept out of the main run. Some are expected to fail; see `tests/hardening/README.md`. |
| `npm run lint` | ESLint over `electron`, `src`, `renderer`. Warnings are informational. |
| `npm run build:css` | Rebuilds `renderer/social/styles.css` from the partials in `renderer/social/styles/`. |
| `npm run css:check` | Fails if `styles.css` is out of date. |
| `npm run smoke` | Launches the real app and walks every screen, saving screenshots. |
| `npm run build:dev` | Unsigned macOS build into `dist/`. |
| `npm run build` / `build:win` / `build:all` | Packaged builds for macOS, Windows or both. |
| `npm run build:signed`, `publish`, `publish:signed` | Signed and published builds. Need your own certificates and tokens (below). |
| `npm run fetch:llama-server`, `fetch:media-tools`, `fetch:lab-vendor` | Download the pinned helper binaries for Creative Analysis into the source tree for dev runs. |

## Tests

- `npm test` runs `scripts/test-isolated.sh`, which checks the Node version, gives the run its own temporary folder, and sets `ALLOW_LEGACY_COLLECTION=1` and `SA_ENABLE_COLLECTION=1` so collection code paths can be exercised. No test touches the network or your real data folder.
- One file: `sh scripts/test-isolated.sh tests/some-file.test.js`
- Electron is replaced with a stub in unit tests, so they run under plain Node.
- The team-backend tests run the real SQL migrations against an in-process Postgres (PGlite).
- Rules for writing tests are in `tests/README-testing-rules.md`.

**Smoke run on sample data**

```bash
node tests/fixtures/fabricate-qa-datasets.cjs mid /tmp/fan-smoke
```

```bash
SMOKE_USER_DATA_DIR=/tmp/fan-smoke node tests/smoke-electron.cjs
```

Quit any running copy of the app first; only one instance can run. Screenshots land in `tests/__shots__/` (gitignored). Add route names after the command to limit the walk. The smoke run currently reports some accessibility warnings and two known screen checks that fail; they are pre-existing, not caused by your change.

## Project map

```text
electron/                 main process
  main.js                 window, scheduler, updater, app lifecycle
  preload.js              the only bridge to the UI (window.api)
  ipc-contract.js         every IPC channel name, defined once
  ipc-handlers.js, ipc/   IPC handlers
  shared/validate.js      sender and input validation
  store/                  JSON settings/accounts stores and the encrypted secret store
  v2/db/                  SQLite connection, migrations, backups, one-time repairs
  v2/db/schema/           numbered .sql schema files
  v2/read-models/         one query module per screen
  v2/write-models/        all write paths
  v2/ingest/              copies collected data into SQLite
  v2/import/              CSV import
  v2/engine/, findings/   anomaly and "what changed" detection
  v2/sync/, v2/team/      optional team sync
  capture/                signed-in dashboard capture window
  capture/shapers/        one parser per dashboard (Spotify, Apple, Amazon, Pandora, Groover, SubmitHub, DailyPlaylists)
  team/                   team backend configuration and sign-in
  calendar/               read-only Google Calendar sync
  creative-analysis/      optional on-device video analysis
  youtube/ twitch/ bluesky/ spotify/ soundcloud/ tiktok/ meta/   platform connectors
  tos-guard.js            the scrapers switch
  collection-switch.js    the collection switch
src/scrapers/             one scraper per platform (off by default)
renderer/                 the UI: plain ES modules, no framework
  social/screens/         one folder per screen
  social/adapters/        turn IPC data into what a screen draws
  social/components/      charts and shared controls
  social/styles/          CSS partials (edit these, never styles.css)
mcp-server/               read-only MCP server (has its own README)
supabase/                 optional team backend schema
build/                    packaging hooks and pinned downloads
scripts/                  CSS build, test runner, demo, generators, diagnostics
tools/validate/           drivers that check live platforms by hand
tests/                    node:test suite, fixtures, smoke harness
config/changelog.json     powers the in-app "What's new"
```

### How data is stored

One SQLite file per user, opened with `node:sqlite` in WAL mode. On startup the app:

1. reads `electron/v2/db/schema/*.sql` in filename order,
2. refuses to open a database that is newer than the code (`E_DB_FORWARD_VERSION`),
3. takes a backup before applying anything new,
4. applies each pending file in its own transaction and records it in `schema_migrations`.

Never edit a schema file that has shipped; add the next number. Tests freeze the applied files by hash.

### How the UI talks to the main process

The window runs sandboxed with context isolation, so the UI cannot touch Node. `preload.js` exposes a fixed `window.api`. Channel names live in `ipc-contract.js`; the preload keeps a mirrored copy because a sandboxed preload cannot load other files, and tests fail if the two drift. Every handler checks the caller is the app's own page before doing anything, and returns `{ ok: false, code }` instead of throwing.

To add a feature that needs new data: add the channel to `ipc-contract.js` and `preload.js`, write the handler, add a read model, then an adapter and screen.

## Building

`npm run build:dev` needs no secrets. A macOS build does need network access and `python3` with `pip`, because the build fetches three pinned helpers for Creative Analysis:

| Helper | Source | Pinned by |
|---|---|---|
| `llama-server` (Apple silicon only) | llama.cpp GitHub release | sha256 in `build/fetch-llama-server.js` |
| `ffmpeg` / `ffprobe` 6.1.1 | `eugeneware/ffmpeg-static` release | sha256 in `build/fetch-media-tools.js` |
| `yt-dlp` | PyPI, `pip --require-hashes` | hashes in `build/fetch-lab-vendor.js` |

A build fails rather than ship a helper whose checksum doesn't match. Licences for these are in `THIRD_PARTY_LICENSES.md`.

What the build hooks do:

- `build/beforeBuild.js`: works out whether the build is signed and notarized, writes `build/build-info.json`, stages the optional team config, fetches the helpers.
- `build/afterPack.js`: strips files for other CPU types and package clutter.
- `build/sign.js`: signs the macOS app (ad-hoc when you have no certificate) and then runs `build/verify-hardening.js`, which checks the packaged security settings match `package.json`.
- `build/notarize.js`: notarizes a Developer ID build; does nothing for unsigned builds.

**Signing and publishing your own builds** (all optional, all your own credentials):

| Goal | Environment |
|---|---|
| Sign (macOS) | `CSC_LINK` and `CSC_KEY_PASSWORD`, or a "Developer ID Application" certificate in your keychain |
| Notarize | `APPLE_TEAM_ID` plus either `APPLE_KEYCHAIN_PROFILE`, or `APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD` |
| Publish to GitHub Releases | `GH_TOKEN` |

A signed build with no notarization credentials fails on purpose.

### GitHub workflows

| File | Runs when | Does |
|---|---|---|
| `ci.yml` | every push and pull request | install, advisory `npm audit`, lint, `npm test`, CSS staleness check |
| `release.yml` | only when started by hand | signed, notarized macOS build, published. Needs the secrets above. |
| `build-windows.yml` | only when started by hand | unsigned Windows installer, uploaded as a build artifact |

### Updates

- Running from source never checks for updates.
- A packaged build checks GitHub Releases of the repository named in `package.json` (`build.publish`) and in `build/beforeBuild.js` (`updaterOwner` / `updaterRepo`), with a fallback in `electron/main.js`. **If you fork, change all three.**
- The updater was written for a private releases feed and reads an access token from `FANMETRICS_UPDATE_TOKEN` or from Settings, Workspace, "Update token". How it behaves against a public repository with no token has not been tested.
- `SA_DISABLE_UPDATES=1` turns update checks off entirely.

## Creative Analysis (optional, off by default)

Analyses short videos from posts on the computer itself. Apple silicon only.

- Turn it on in Settings. Nothing downloads until you press "Download model".
- The model is Gemma 4 E4B (two files, about 6 GB) from Hugging Face `unsloth/gemma-4-E4B-it-GGUF`, pinned to one revision and checksum-verified. Its use is subject to Google's Gemma terms.
- Inference runs through a bundled `llama-server` bound to `127.0.0.1`. It stops after 30 minutes idle.
- A small Python package in `electron/creative-analysis/lab/` drives the analysis and uses `yt-dlp` to fetch the post's video from the platform.
- Network use: the model download, and fetching the video. The app does not send video or results to any cloud AI service. (The Python package can use cloud providers when run by hand with other flags; the app never passes them.)
- For a dev run, fetch the helpers first with the three `npm run fetch:*` commands. Set `FANMETRICS_PYTHON` to choose the Python interpreter.

## MCP server

`mcp-server/` lets an AI assistant query your saved data. It opens the database read-only, registers no write tools, and limits free-form queries to a single `SELECT`-style statement. Setup and the tool list are in [`mcp-server/README.md`](../mcp-server/README.md). It looks for the database at the macOS default path; set `SA_DB_PATH` on other systems or for demo data.

## Security model in brief

| Area | Where |
|---|---|
| Sandboxed, context-isolated window; no new windows; navigation locked to the app page | `electron/main.js` |
| Strict content security policy (no network from the UI) | `renderer/index.html` |
| IPC sender and input validation | `electron/shared/validate.js`, `electron/ipc/_wrap.js` |
| Secrets encrypted with the OS keychain (`safeStorage`), never stored in plain text | `electron/store/secret-store.js` |
| Scrapers off unless you opt in | `electron/tos-guard.js` |
| Collection off unless you opt in | `electron/collection-switch.js` |
| Diagnostics export is built from scratch, redacted, and scanned for leaks before writing | `electron/diagnostics-export.js` |
| Packaged-app fuses and entitlements verified at build time | `package.json` `electronFuses`, `build/verify-hardening.js` |
| Downloaded helpers and models verified by checksum | `build/supply-chain.js`, `electron/creative-analysis/model-verify.js` |

One fuse, `runAsNode`, is left on deliberately: the in-app Chromium installer needs it. See [SECURITY.md](../SECURITY.md) for how to report a problem.

## Things that will look odd

- Code comments often cite files under `docs/…`, plan numbers, and release names. Those were the original team's private planning notes and are not part of this repository.
- Environment variables use two prefixes, `SA_` (older) and `FANMETRICS_`. Both are current.
- Day and week boundaries are fixed to US Central time.
