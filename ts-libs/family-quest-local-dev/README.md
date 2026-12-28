# @peterjokumsen/family-quest/local-dev

Backend-only local staging development host for Family Quest. Never imported by
the Angular application or production deployment bundles.

It validates an explicitly gitignored `.env.local`, an external staging
service-account key file and a separate trusted staging allowlist
(`~/.config/family-quest/staging-trust.json`). It wires the API composition
root to real Google Sheets/Drive transports with read-only scopes, canonical
v3 runtime schema/digest/asset verification and the verified repository. Request
and invitation writes are deliberately disabled (`writeEnabled: false`).

Use `pnpm family-quest:setup:staging`, `pnpm family-quest:check:staging` and
`pnpm family-quest:dev:staging`; see
[`docs/family-quest/operations-runbook.md`](../../docs/family-quest/operations-runbook.md)
and
[`docs/family-quest/schema-reconciliation.md`](../../docs/family-quest/schema-reconciliation.md)
for setup, reconciliation, stop and troubleshooting steps.
