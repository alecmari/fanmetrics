# Fanmetrics

![Fanmetrics showing an artist's week on the Today screen](docs/images/fanmetrics.jpg)

A desktop app that pulls an artist's social and streaming numbers into one
local dashboard: followers, posts, comments, releases, streams, audience
cities and playlist pitching, across a dozen platforms.

It was built for a small music management team, who used it every day to
report on their artists. Everything runs on your machine and stays in a local
SQLite database. There's no server and no account to create.

> **Status:** shared as-is. It works for the workflow it was built for, but
> it's not actively maintained, and the scrapers in particular will break as
> platforms change their sites. Issues and pull requests are welcome, but
> replies may be slow.

## What it does

- **Today:** what changed this week across every platform, on a layout you can rearrange.
- **Timeline / Event calendar:** milestones and what happened around them.
- **Audience:** follower growth, personas, and where listeners are (countries and cities).
- **Content:** posts and comments per platform, with per-post metrics.
- **Music / Releases:** releases, versions and per-track streams across Spotify, Apple Music, Amazon, Pandora, YouTube.
- **Pitching:** playlist submissions and outcomes, grouped by song.
- **Compare / Explore:** stack any metrics on one chart and export reports.
- **Roster:** several artists, each with multiple platform accounts and personas.
- **Read-only MCP server** (`mcp-server/`) so an AI assistant can query your data.

## Try it with sample data

You need Node 24 (see `.nvmrc`) on macOS. Windows builds exist but get less testing.

```bash
npm install
npm run demo
```

`npm run demo` generates made-up artists into `.demo-data/` and opens the app on
them. Your real data folder isn't touched. Pick a different size with
`npm run demo -- indie` (or `mid`, `agency`, `edge`, `empty`).

To run it on your own data:

```bash
npm start
```

Collecting is off on a fresh install, so a Mac that only views reports never
collects by accident. To collect on your Mac, either:

- turn on the **Collector Mac** panel under **Settings › Connections & keys**
  and restart. Manual refreshes then work. Scheduled sweeps also wait for the
  optional team server to confirm this Mac as the team's collector.
- or, on a single Mac with no team server, start the app with
  `SA_ENABLE_COLLECTION=1 npm start`. That turns on refreshes and scheduled
  sweeps for that run.

## Where the data comes from

| Source | Platforms | Notes |
|---|---|---|
| Official APIs | YouTube, Twitch, Bluesky, Spotify (public artist data), SoundCloud, Instagram, Facebook, TikTok | Bring your own developer app or API key where the platform needs one. Enter it in **Settings › Connections & keys**; it's stored encrypted. |
| Signed-in dashboards | Spotify for Artists, Apple Music for Artists, Amazon Music for Artists, Pandora AMP, Groover, SubmitHub, DailyPlaylists | You sign in inside the app's own window and it reads what the page loads. |
| CSV import | Spotify for Artists, Apple Music, Amazon Music, Pandora, YouTube, SubmitHub | Export from each dashboard and drop the file in. |
| Scrapers (**off by default**) | Instagram, TikTok, Facebook, SoundCloud, YouTube Music | See below. |

No keys are bundled, and the app doesn't read a `.env` file. Step-by-step setup
for every platform is in [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Scrapers

The scrapers use browser automation and unofficial endpoints, which **may break
the Terms of Service** of the platforms involved. They're included because
they were part of the original tool, and they're **off by default**. To turn
them on, set an environment variable when you start the app:

```bash
SA_ENABLE_SCRAPERS=1 SA_ENABLE_COLLECTION=1 npm start
```

If you turn them on:

- Only use them on accounts you own or are authorized to manage.
- Your platform accounts can be rate-limited, flagged or banned. That risk is yours.
- Expect them to break without warning when a platform changes its site.

`SA_DISABLE_LEGACY_COLLECTION=1` forces them off whatever else is set. The
switch lives in `electron/tos-guard.js`.

## Documentation

| Guide | What's in it |
|---|---|
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Connecting each platform, where data lives, every switch, forking checklist |
| [docs/TEAM-SYNC.md](docs/TEAM-SYNC.md) | Optional: sharing data across a team with your own Supabase project |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Running, testing, building, project map, security model, local AI |
| [mcp-server/README.md](mcp-server/README.md) | Letting an AI assistant query your data, read-only |
| [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) | How to contribute and how to report a problem |

## Project layout

```text
electron/      main process: storage, read models, IPC, connectors, capture
src/scrapers/  one file per platform
renderer/      the UI (plain ES modules, no framework)
mcp-server/    read-only MCP server over the local database
supabase/      optional team-sync backend (database schema only)
docs/          setup and developer guides
tests/         node:test suite (~23,000 tests)
```

## Development

```bash
npm test            # full test suite
npm run lint
npm run build:css   # regenerate renderer/social/styles.css after editing styles/
npm run build:dev   # unsigned macOS build into dist/
```

Running from source never checks for updates. A packaged build checks the
GitHub repository named in `package.json` (`build.publish`); if you fork, see
the forking checklist in [docs/CONFIGURATION.md](docs/CONFIGURATION.md), or
start the app with `SA_DISABLE_UPDATES=1`. More in
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Known limits

- Google Calendar sync and YouTube Analytics sign-in are in the code but can't be set up yet: the original team's Google credentials were removed and there's no screen to enter your own.
- The Spotify public connection currently needs an Apify token as well as a Spotify developer app.
- Team sync works only with a Supabase-hosted project, and has not been stood up from this public copy by anyone else yet.
- Days and weeks are counted in US Central time (`America/Chicago`), because that's where the original team worked. It isn't a setting yet.
- The sample files under `tests/fixtures/` came from real dashboard responses. Names, titles, links and IDs are replaced with stand-ins; the numbers are left as recorded.

## Disclaimer

This project isn't affiliated with, endorsed by, or connected to any of the
platforms it reads from. All product names and trademarks belong to their
owners. The software is provided "as is", without warranty of any kind (see
[LICENSE](LICENSE)). You're responsible for how you use it, including
complying with each platform's terms and with the law where you live.

## Credits

Designed and built by Alec Marinov with AI coding agents.

The laptop in the image above is the MacBook 3D model by
[jackbaeten](https://sketchfab.com/3d-models/macbook-pro-m3-16-inch-2024-8e34fc2b303144f78490007d91ff57c4)
on Sketchfab, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), adapted
with custom display content, materials and animation. The artist shown is made up.
