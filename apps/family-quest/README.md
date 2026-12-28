# Family Quest

Family Quest is a mobile-first, invitation-only family quest tracker. This
workspace contains the initial local shell scaffold from issue
[#245](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/245)
and uses **synthetic data only** — no private family records, identifiers,
credentials or assets belong in this public repository.

## Local commands

```bash
# serve the synthetic mock app locally (credential-free default)
pnpm exec nx serve family-quest

# one-time staging-only local setup (prompts; writes gitignored .env.local + external trusted policy)
pnpm family-quest:setup:staging
# validate local staging configuration offline (no Google network call)
pnpm family-quest:check:staging
# start Angular + loopback staging backend together (loopback-only, read-only, no-store)
pnpm family-quest:dev:staging

# production build (includes the shell-only service worker)
pnpm exec nx build family-quest

# staging build used by PR previews (compatible configuration)
pnpm exec nx build family-quest --configuration=staging

# affected checks
pnpm exec nx affected -t lint test build --base=origin/main

# project tests
pnpm exec nx run-many -t test --projects=family-quest,family-quest-data-access,family-quest-feature-shell,family-quest-feature-quests

# mobile smoke E2E (uses system Chrome; CI uses static server)
pnpm exec nx run family-quest:e2e
CI=true pnpm exec nx run family-quest:e2e

# deployment gate/artifact dry-run checks and local dev tooling tests
pnpm run test:family-quest-deploy
```

## Staging-only local development (#314)

Default development, production/staging static builds and CI remain synthetic
and credential-free. The explicit `staging-local` Angular configuration swaps
only the data source to the same-origin HTTP repository (`/api`) served through
the dev proxy at `http://127.0.0.1:4200`; the backend runs on loopback and
uses the real Google Sheets/Drive read adapters through the existing API
composition root, runtime verifier and verified v2 repository. Local staging
is read-only (no write serializer), loopback-only, non-cacheable and fails
closed on missing, malformed, wrong-environment, production or untrusted
configuration. Browser code never receives Google credentials or direct
provider access.

One-time setup stores the existing staging service-account JSON key outside
the worktree with `0600` permissions, writes the explicitly gitignored
backend-only `.env.local` (see `.env.local.example`) and an external trusted
staging allowlist at `~/.config/family-quest/staging-trust.json`. Startup and
configuration errors are actionable but redacted; `pnpm
family-quest:dev:staging` prints the ready URL and stops both processes
together on `Ctrl+C`/failure. If the staging workbook schema is still the
legacy 17-tab layout it fails closed at runtime verification without
migrating or fabricating data. See
[`docs/family-quest/operations-runbook.md`](../../docs/family-quest/operations-runbook.md)
for exact setup/start/stop, troubleshooting, offline-vs-live limits and
owner-authorized staging smoke-test steps.

## Structure

- `apps/family-quest` — standalone Angular application shell, lazy routes,
  Material theme and service-worker registration.
- `ng-libs/family-quest/feature-shell` — responsive Material shell/navigation,
  Home overview, Guild roster with validated synthetic profile editing,
  Settings with accessible light/dark/system themes and independent RPG/
  cartoon/pixel artwork-style preferences. Display preferences persist only
  non-sensitive theme/style choices in browser localStorage with bundled
  neutral fallbacks; private family data is never stored client-side.
- `ng-libs/family-quest/data-access` — provider-neutral
  `FAMILY_QUEST_REPOSITORY` injection-token seam and deterministic
  `SyntheticQuestRepository` (synthetic data only).
- `ng-libs/family-quest/feature-quests` — lazy-loaded sample quests view
  consuming the data-access seam.
- `e2e/` + `playwright.config.mts` — Playwright mobile journey covering
  Home/Quests/Guild/Settings navigation, profile editing, independent theme and
  artwork-style options, persistence across reload, focus/touch-target
  accessibility checks and no dead Journal route; configured as the `e2e`
  target of the `family-quest` project.

Future domain contracts, authentication and real persistence replace only the
repository implementation behind the injection token; UI tests and the local
vertical slice continue to use deterministic synthetic fixtures. Guild profile
updates validate the actor, payload, revision/conflict and idempotency through
the focused data-access port without mutating fixtures directly.

## Deployment and CI

`public/staticwebapp.config.json` pins SPA fallback (excluding `/api/*`) and
`platform.apiRuntime: node:22`. `scripts/family-quest-swa-artifact.mjs` packages
synthetic static-only previews (excluding API artifacts/secrets) and an optional
future production API seam; bounded affected-only E2E runs through
`family-quest:e2e` in CI. Family Quest Azure login, Bicep, deploy and cleanup
remain fail-closed behind the explicit `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED` gate
and protected `family-quest-production` environment until #258 authorization.
See [`docs/family-quest/deployment-ci.md`](../../docs/family-quest/deployment-ci.md).

## PWA cache boundary

`ngsw-config.json` caches only the application shell and neutral bundled icons
(`assetGroups`). It intentionally has no `dataGroups`, API routes, or private
family content; private data must never be cached for offline use.

## Private specification and playbooks

The canonical Family Quest Living Specification v0.2 is maintained outside this
public repository and is available only through owner-only handoff. Treat
proposed/open items in that specification separately from agreed decisions.

Repository delivery follows `AGENTS.md` and the canonical playbooks under
`.agents/workflows/` (see
[`docs/AGENT_PLAYBOOKS.md`](../../docs/AGENT_PLAYBOOKS.md)); do not create
duplicate lifecycle scaffolding.
