# Contributing

Thanks for looking. This project is shared as-is, so replies may be slow, but issues and pull requests are welcome.

## Getting set up

```bash
npm install
```

```bash
npm run demo
```

Use Node 24 (`.nvmrc`). The demo opens the app on made-up data and leaves your real data alone. Details: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Before you open a pull request

- `npm test` passes. To run one file: `sh scripts/test-isolated.sh tests/your-file.test.js`
- If you touched anything in `renderer/social/styles/`, run `npm run build:css` and commit the regenerated `styles.css`.
- If you changed what a screen shows, run `npm run smoke` and look at the screenshots.

## House rules

- **No real data.** Fixtures and examples use invented artists, titles, links and IDs. Don't paste real dashboard responses, account names or tokens into tests or issues.
- **Never edit a shipped schema file** in `electron/v2/db/schema/` or `supabase/platform-migrations/`. Add the next number.
- **New IPC channels** go in both `electron/ipc-contract.js` and `electron/preload.js`; a test checks they match.
- **Scrapers stay off by default.** Changes must keep `electron/tos-guard.js` as the single switch.
- Test-writing conventions are in `tests/README-testing-rules.md`.

## Good first contributions

- A settings field for your own Google sign-in credentials, which would bring Google Calendar sync and YouTube Analytics back (see [docs/CONFIGURATION.md](docs/CONFIGURATION.md)).
- Making the day and week boundary a setting instead of fixed US Central time.
- Letting the Spotify public connection work without an Apify token.
- Trying the team backend on a fresh Supabase project and fixing what the guide gets wrong.
