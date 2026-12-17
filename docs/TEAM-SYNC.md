# Team sync with your own Supabase project

Fanmetrics works fully on one computer with no server. Team sync is optional: it lets several people in one organization see the same data, with one computer doing the collecting.

This guide is for someone setting up their **own** Supabase project. No project is bundled with the app, and a build with no project configured simply shows team sync as unavailable.

## What you get

| Needs the backend | Works without it |
|---|---|
| Cloud sign-in (email and password) | Everything on a single computer |
| Creating an organization and enrolling devices | Collecting, imports, dashboards, releases, calendar |
| Invitations, roles, removing members or devices | The local MCP server |
| "Editions": the collecting computer publishes signed snapshots and the others pull them | Local AI features |
| Streaming-capture locks, device health, sync cross-checks | |

Roles are `owner`, `admin`, `manager`, `artist` and `viewer`. The default license row allows 6 seats and 2 devices per user (`supabase/platform-migrations/0001_team_platform_foundation.sql`, `0006_inapp_identity.sql`).

## What is in `supabase/`

| Path | What it is |
|---|---|
| `platform-migrations/0001` to `0015` | The schema. This is the only set you apply. |
| `platform-migration-checks/` | Self-checking SQL for 0010 to 0015. Each runs inside `BEGIN … ROLLBACK`. |
| `provisioning/owner-allowlist-seed.example.sql` | Template for allowing your owner account to create the organization. |
| `provisioning/staging-owner-allowlist-seed.sql` | The original team's copy, with a placeholder id. Kept for reference; don't run it. |
| `legacy-mesh-migrations/`, `functions/prune-deltas/` | An earlier, retired sync design. **Do not apply or deploy.** Nothing in the app uses them. |
| `platform-migrations/README.md` | The original team's working log. Its project names, dates and ledger describe their projects, not yours. |

There are no edge functions to deploy and no storage buckets to create by hand. Migration 0010 creates two private buckets, `editions` (45 MiB per file) and `covers` (2 MiB per file), with their access rules.

## Limits to know first

- **Hosted Supabase only.** The app accepts a project address of the exact form `https://<20-character-ref>.supabase.co`, or a loopback address for a local `supabase start` stack. A custom domain or self-hosted Supabase is refused. The rule lives in one place, `electron/team/relay-config.js`, if you need to relax it.
- **No sign-up screen.** The app signs in with email and password but never creates accounts. You create each person's account in the Supabase dashboard (or through the Auth API).
- **Invitations are codes, not emails.** The app shows a one-time code and you pass it on yourself.
- **Not battle-tested outside one team.** These migrations ran in production for the team that built the app. Nobody has yet stood up a second, independent project from this public copy, so expect to read an error message or two.

## 1. Create and prepare the project

1. Create a Supabase project. Note its project ref (20 lowercase letters and digits) from Project Settings.
2. **Auth:** keep the Email provider on, with **Confirm email on**. Invitations only work for confirmed addresses. Consider turning off public sign-ups; organization creation is separately locked to an allowlist either way.
3. **Extensions:** `pgcrypto` must be in the `extensions` schema (the Supabase default). If it is missing: `create extension if not exists pgcrypto with schema extensions;`
4. **Data API:** leave `public` exposed. Do **not** expose `sync_authz` or `sync_ingest`.
5. **Storage:** check the project's global upload limit is at least 45 MB.

## 2. Apply the migrations

Apply `0001` through `0015` in order, one file at a time, sending each file unchanged as UTF-8. Every file starts with a guard that refuses to run out of order.

```bash
for f in supabase/platform-migrations/00*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f" || break; done
```

`DATABASE_URL` is your project's direct Postgres connection string. Keep it out of the repo; it is a server secret.

Notes:

- The original team applied these with the Supabase MCP tool (`apply_migration`, one file per call). The `psql` route above has not been run against a hosted project by them. It should behave the same, because the test suite replays these exact files against Postgres in order (`tests/platform-migration-checks-chain.test.js`).
- Do not paste `0001` to `0009` into the dashboard SQL editor. They contain non-ASCII characters that the editor can alter.
- Do not use `supabase db push` from this repo. There is no `supabase/config.toml` and the files are not in the CLI's migration layout.

Optional check, **on a throwaway project only** (the check files insert temporary Auth users, then roll back): after each of 0011 to 0015, run the matching file in `platform-migration-checks/` as `postgres`. Success is a single row reading `NNNN CHECKS PASSED`. The 0010 check is superseded once 0011 is applied, and the 0011 check once 0013 is applied.

You can validate the files offline at any time:

```bash
sh scripts/test-isolated.sh tests/platform-migration-checks-chain.test.js
```

## 3. Create the owner and allow them to start the organization

1. In the dashboard, under Authentication, add the owner's user (email and password) and confirm the email.
2. Copy that user's id.
3. Open `supabase/provisioning/owner-allowlist-seed.example.sql`, replace the placeholder id in all three places, and run it as `postgres`.

Without step 3 the app refuses to create an organization (`E_ORG_BOOTSTRAP_FORBIDDEN`). This is deliberate: it stops anyone who can sign up from creating organizations in your project.

## 4. Point the app at your project

The app needs three client-safe values. Copy `.env.mesh.example` and fill it in:

```
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_ANON_KEY=<publishable key>
SUPABASE_PROJECT_REF=<project-ref>
```

| Value | Where to find it | Rule the app enforces |
|---|---|---|
| `SUPABASE_URL` | Project Settings, API | Exactly `https://<ref>.supabase.co`. No path, port or trailing extras. |
| `SUPABASE_ANON_KEY` | Project Settings, API keys | A publishable key (`sb_publishable_…`) or the legacy `anon` JWT. A secret or `service_role` key is rejected. |
| `SUPABASE_PROJECT_REF` | Project Settings, General | Must match the ref inside the URL. Leave it out only for a loopback URL. |

Where the file goes:

- **Running from source:** save it as `.env.mesh` in the repo root. It is gitignored.
- **Building an installer for your team:** save it as `.env.mesh.client` in the repo root before `npm run build`. The build checks it, refuses any other key name, and ships it inside the app as `Resources/.env.mesh`. With no file, the build ships a placeholder and team sync stays off.
- **GitHub Actions (Windows build):** set repository *Variables* `SA_SUPABASE_URL` and `SA_SUPABASE_PUBLISHABLE_KEY`.

A `SUPABASE_URL` set in your shell overrides the file, which is an easy way to end up pointed at the wrong project.

**What is safe to ship:** the URL, the publishable key and the ref. They are designed to be public; row-level security and server-side functions do the protecting. **What never ships:** the secret key, the `service_role` key and the database connection string. The desktop app never reads them.

## 5. First run

1. Open Settings, Account. Turn on team sync and sign in as the owner.
2. Create the organization (name and short slug).
3. This computer enrolls as the organization's first device and becomes the **writer**: the one computer whose collected data the team trusts. Later devices enroll as readers.

## 6. Add teammates

1. Create the teammate's Auth account in the dashboard, with a confirmed email.
2. In Settings, Team, the owner or an admin issues an invitation for **that same email** and a role. The app shows a one-time code, valid for 24 hours by default (1 to 168 hours).
3. Send the code to them yourself.
4. They sign in under Settings, Account, choose "Enter an invitation" and paste it. Their computer enrolls as a reader.

An owner cannot be invited; ownership comes only from creating the organization. Members and devices are removed from Settings, Team.

## 7. Choose the collecting computer

- The owner can move the writer role to another device in Settings, Team.
- "Collector Mac" in Settings is a local request to run scheduled collection on this computer. Scheduled runs only happen while the server has confirmed this device as the writer within roughly the last 10 days. Otherwise the scheduler reports `E_SCHED_COLLECTOR_NOT_WRITER` or `E_SCHED_COLLECTOR_ROLE_STALE` and waits.
- For a single computer with no server, start the app with `SA_ENABLE_COLLECTION=1` instead. See [CONFIGURATION.md](CONFIGURATION.md).
- "Publish streaming history to the team" (owner only, on the writer) seeds the team with the writer's existing streaming data.

## How it protects data

- Every write goes through a server-side function that checks the signed-in user and records an entry in an activity log. Clients cannot write tables directly.
- Invitation codes are generated in the database and shown once. Only a hash is stored.
- Row-level security is on for every table. Several tables have no direct-access rules at all and are reachable only through those functions.
- After applying, run Supabase's security and performance advisors on the project and read what they flag.

## Leftovers from the original team

You may run into these while reading the code. None affect a fresh project.

- Comments and the migrations README mention projects called `sa-staging` and `sa-prod` with made-up refs, and cite a `docs/` tree that is not part of this public copy.
- `scripts/platform-migrations-preflight.mjs` is an offline ordering check written around those projects.
- `scripts/two-instance/` is the original two-computer proof harness. It has a pinned organization id and writes to paths that don't exist here; treat it as a reference, not a tool.
- A fallback organization name, "Green Door Artists", appears in `electron/team/controller.js` and local schema file `062`. It is a made-up name and does nothing unless an organization with that name exists.
