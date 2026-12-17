# Configuration

Where your data lives, how to turn collecting on, how each platform connects, and every environment switch.

**The short version:** API keys are entered inside the app (Settings, Connections & keys) and stored encrypted. The app does not read a `.env` file. Environment variables are only used for a handful of on/off switches, set in front of the start command.

## First run

On an empty install the app shows a Welcome screen with three choices:

- **Start fresh:** a three-step intro, then add an artist and connect accounts.
- **Join your team:** sign in or enter an invitation code. Only works if your build is pointed at a team backend ([TEAM-SYNC.md](TEAM-SYNC.md)).
- **Restore a backup:** import a workspace `.zip` exported from another install.

After that you still need to: add artists, enter keys under Settings, Connections & keys, and turn collecting on (next section). Until collecting is on, no refresh runs.

## Turning collecting on

Collecting is off on a fresh install so a computer that only views reports never collects by accident.

| How | What you get |
|---|---|
| `SA_ENABLE_COLLECTION=1 npm start` | Manual refreshes **and** scheduled sweeps for that run. Use this on a single computer with no team backend. |
| Settings, Connections & keys, "Collector Mac" panel, then restart | Manual refreshes. Scheduled sweeps additionally wait until a team backend confirms this computer as the team's writer, so with no backend they never run. Only an owner, admin or manager can switch it on; a solo install counts as the owner. |

Scheduled sweeps also need the automatic-collection setting on and a frequency other than manual. Defaults: weekly, on Sunday, at 9:00.

Scrapers are a separate, second switch: see the README's Scrapers section.

## Connecting each platform

Everything you enter is stored in `secrets.enc` in your data folder, encrypted through the operating system's keychain. If the system cannot encrypt, the app refuses to save rather than store plain text. One exception: the Twitch Client ID (not the secret) is kept in `settings.json`.

No shared developer credentials are bundled. Where a row says "your own app", you register one with that platform; it is free in every case listed.

### Official APIs

| Platform | What to enter in Settings, Connections & keys | You need to create |
|---|---|---|
| YouTube | "YouTube Data API" key | A Google Cloud API key with YouTube Data API v3 enabled |
| Twitch | Client ID and Client Secret | An app at the Twitch developer console. No redirect address needed. |
| Bluesky | Nothing | Nothing. Uses the public, keyless API. |
| Spotify (public artist data) | Client ID and Client Secret, **and** an Apify token | A Spotify developer app, and an Apify account. Both are required today. |
| SoundCloud | Client ID and Client Secret | A SoundCloud app |
| Instagram and Facebook | Meta App ID and App Secret, then press Connect | A Meta developer app |
| TikTok | Client Key and Client Secret, then press Connect | A TikTok developer app with Login Kit |

**Instagram and Facebook sign-in details.** Connect opens Facebook Login in your normal browser and returns to the app on a temporary local address, `http://127.0.0.1:<port>/callback`. The port is chosen by the system each time. Permissions requested: `pages_show_list`, `pages_read_engagement`, `read_insights`, `instagram_basic`, `instagram_manage_insights`. Alternatively, paste a long-lived System User token in the Facebook token row.

**TikTok sign-in details.** Same local-address pattern, callback path `/callback`. The TikTok card has an optional fixed-port field; register `http://127.0.0.1:<that port>/callback` as the redirect address in your TikTok app. Permissions requested: `user.info.basic`, `user.info.stats`, `video.list`.

### Signed-in dashboards (capture window)

For dashboards with no public API, the app opens the real site in its own window. You sign in yourself; the app only reads what the page loads. It never clicks, submits or stores your password unless you choose to save it.

| Dashboard | Also importable as CSV |
|---|---|
| Spotify for Artists | yes |
| Apple Music for Artists | yes |
| Amazon Music for Artists | yes |
| Pandora AMP | yes |
| Groover | |
| SubmitHub | yes |
| DailyPlaylists | |

YouTube exports can also be imported as CSV. You need your own login for each dashboard. These dashboards have their own terms; reading your own data through a signed-in window is your call to make.

### Scrapers (off by default)

Instagram, TikTok, Facebook and SoundCloud also have older browser-automation paths, and YouTube Music is scraper-only. They run only with `SA_ENABLE_SCRAPERS=1` and may break those platforms' terms. Their browser sessions are kept in your data folder. Prefer the official connections above.

### Other integrations

| Integration | Setup |
|---|---|
| Google Sheets export | Settings, Data & backups: the path to a Google service-account JSON file and a spreadsheet ID. Share the sheet with the service account's address. |
| Tour listing pages (Songkick, Bandsintown, AllEvents) | Paste each artist's page address in Settings, Calendars. Stored as links; nothing is fetched. |
| MusicBrainz | Nothing. Used for recording-code lookups, at most about one request a second. It identifies itself with this repository's address; change `MB_USER_AGENT` in `electron/v2/integrations/musicbrainz.js` if you fork. |
| Cover art | Nothing. Uses Apple's public search API. |

### Not usable yet in this public copy

- **Google Calendar sync** and **YouTube Analytics** (the sign-in kind, as opposed to the API key above). The code for both is present, but the original team's Google sign-in credentials were removed and there is currently no screen to enter your own. The app says so plainly instead of failing. Wiring a credentials field for these would be a good first contribution.

## Where your data lives

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/Fanmetrics` |
| Windows | `%APPDATA%\Fanmetrics` (Electron's default; less tested) |
| Running from source | A separate folder next to it named `fanmetrics-dev-<code>`, one per checkout, so development never touches an installed copy's data |

Set `SA_USER_DATA_DIR` to use any folder you like.

Inside the folder:

| File or folder | Contents |
|---|---|
| `fanmetrics.sqlite` | All collected and imported data |
| `settings.json`, `accounts.json` | Preferences and the artist/account list |
| `secrets.enc` | Encrypted keys and tokens |
| `backups/` | Nightly database backups, 14 kept, on by default |
| `models/` | The optional Creative Analysis model |
| `playwright-browsers/` | Chromium, downloaded on first need |
| `ig-sessions/`, `fb-sessions/`, `tt-sessions/` | Scraper browser sessions, if you use scrapers |

Logs go to the system's usual log folder for the app (`main.log`, `updater.log`).

To move to another computer, use the workspace export in Settings and "Restore a backup" on the other side. Secrets are tied to the keychain of the computer that saved them, so expect to re-enter keys.

## Environment variables

Set them in front of the command: `NAME=value npm start`.

### Everyday

| Variable | Effect |
|---|---|
| `SA_ENABLE_COLLECTION=1` | Collect on this computer for this run |
| `SA_ENABLE_SCRAPERS=1` | Opt in to scrapers |
| `SA_DISABLE_LEGACY_COLLECTION=1` | Force scrapers off; wins over everything |
| `SA_DISABLE_UPDATES=1` | No update checks |
| `SA_USER_DATA_DIR=<folder>` | Use this data folder |
| `SA_DB_PATH=<file>` | Database file for the MCP server |
| `FANMETRICS_HEADED=1` | Show scraper browser windows instead of hiding them |
| `FANMETRICS_PYTHON=<path>` | Python interpreter for Creative Analysis |

### Team sync

| Variable | Effect |
|---|---|
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEY`), `SUPABASE_PROJECT_REF` | Point the app at a team backend. Normally set in `.env.mesh`, not the shell. See [TEAM-SYNC.md](TEAM-SYNC.md). |
| `SA_TEAM_CAPTURE`, `SA_SERVICE_EDITIONS` | Developer overrides for team streaming capture. Set both or neither. |

### Updates

| Variable | Effect |
|---|---|
| `FANMETRICS_UPDATE_TOKEN` | GitHub token for a private releases feed |
| `SA_DEV_UPDATE_CHECK=1` | Allow update checks when running from source |

### Building and releasing

| Variable | Effect |
|---|---|
| `CSC_LINK`, `CSC_KEY_PASSWORD` | Code-signing certificate |
| `APPLE_TEAM_ID` with `APPLE_KEYCHAIN_PROFILE`, or with `APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD` | macOS notarization |
| `GH_TOKEN` | Publishing to GitHub Releases |
| `BUILD_CHANNEL` | Update channel name, default `latest` |
| `FANMETRICS_DISTRIBUTION_BUILD=1` | Treat any unpinned download as a build failure |
| `MEDIA_TOOLS_OMIT=1` | Build without bundling ffmpeg |
| `LLAMA_SERVER_TAG`, `LLAMA_SERVER_SHA256`, `MEDIA_TOOLS_VERSION`, `MEDIA_TOOLS_SHA256_FFMPEG`, `MEDIA_TOOLS_SHA256_FFPROBE`, `YT_DLP_VERSION` | Override a pinned helper version or checksum |
| `LLAMA_SERVER_ALLOW_UNPINNED`, `MEDIA_TOOLS_ALLOW_UNPINNED`, `LAB_VENDOR_ALLOW_UNPINNED` | Development-only escape from checksum pinning. Refused in distribution builds. |
| `SA_SUPABASE_URL`, `SA_SUPABASE_PUBLISHABLE_KEY` | GitHub Actions repository variables for the Windows build |

### Tests and development

| Variable | Effect |
|---|---|
| `ALLOW_LEGACY_COLLECTION=1` | Test-only alias for the scrapers switch. The test runner sets it. |
| `SA_ANY_NODE=1` | Skip the test runner's Node version check |
| `SMOKE_USER_DATA_DIR=<folder>` | Data folder for the smoke run |
| `SMOKE_EXPECT_POPULATED=1` | Smoke run treats empty screens as failures |
| `QA_ANCHOR_DATE=YYYY-MM-DD` | "Today" for generated sample data |
| `SA_NO_FOCUS=1`, `SA_SHOW_WINDOW=1` | Run in the background without taking focus |
| `CAPTURE_DIAG=1`, `APPLE_CAPTURE_DIAG=1` | Extra capture-window logging |
| `SA_INTERNAL_TIER` | An internal feature tier that also needs a build stamp; it does nothing in a normal build |

## Forking checklist

1. `package.json`: `build.appId`, `build.productName`, `build.publish.owner` and `repo`.
2. `build/beforeBuild.js` (`updaterOwner`, `updaterRepo`) and the fallback in `electron/main.js`.
3. `MB_USER_AGENT` in `electron/v2/integrations/musicbrainz.js`.
4. Icons in `assets/`.
5. Your own platform apps and keys, entered in Settings.
6. Optional: your own team backend ([TEAM-SYNC.md](TEAM-SYNC.md)).
