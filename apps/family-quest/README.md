# Family Quest

Family Quest is a mobile-first, invitation-only family quest tracker. This
workspace contains the initial local shell scaffold from issue
[#245](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/245)
and uses **synthetic data only** — no private family records, identifiers,
credentials or assets belong in this public repository.

## Local commands

```bash
# serve the app locally
pnpm exec nx serve family-quest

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

# deployment gate/artifact dry-run checks
pnpm run test:family-quest-deploy
```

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
