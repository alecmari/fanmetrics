# Security

Fanmetrics is shared as-is and is not actively maintained, so there is no guaranteed response time. Reports are still welcome.

## Reporting a problem

Please use GitHub's private vulnerability reporting on this repository (Security tab, "Report a vulnerability") rather than a public issue, so the details aren't visible before there is a fix.

## What to keep in mind when running it

- Keys and tokens you enter are stored encrypted through your operating system's keychain, in your data folder. They are never written to the repository.
- Never commit `.env`, `.env.mesh`, `.env.mesh.client`, `credentials.json` or anything from your data folder. They are gitignored.
- For team sync, only the project address, publishable key and project ref belong in the app. A secret or `service_role` key must never be placed in a client file; the app and the build both reject it.
- Scrapers are off by default and may break platform terms. Turning them on is your decision and your risk.
- The sample data under `tests/fixtures/` uses stand-in names and identifiers. If you spot anything that looks like a real person, account or credential, please report it the same way.

A summary of the app's protections is in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#security-model-in-brief).
