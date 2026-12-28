# @peterjokumsen/family-quest/local-dev

Backend-only local staging development host for Family Quest. This package is
never imported by the Angular application or production deployment bundles.

It validates an explicitly gitignored `.env.local` configuration, an external
staging service-account key file, and a separate trusted staging allowlist
(`~/.config/family-quest/staging-trust.json`). It wires the existing
`@peterjokumsen/family-quest/api` composition root to the existing real Google
Sheets/Drive transports with read-only scopes, existing runtime verification
and the v2 verified repository. Mutations remain disabled because no write
serializer is supplied.

Use `pnpm family-quest:setup:staging`, `pnpm family-quest:check:staging` and
`pnpm family-quest:dev:staging`; see
[`docs/family-quest/operations-runbook.md`](../../docs/family-quest/operations-runbook.md)
for setup, stop and troubleshooting steps. Live Google calls only occur when
an owner runs the staging command with real credentials; automated tests use
synthetic files and fake transports.
