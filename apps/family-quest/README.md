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

# affected checks
pnpm exec nx affected -t lint test build --base=origin/main

# project tests
pnpm exec nx test family-quest family-quest-data-access family-quest-feature-shell family-quest-feature-quests

# mobile smoke E2E (uses the system Google Chrome install)
pnpm exec nx run family-quest:e2e
```

## Structure

- `apps/family-quest` — standalone Angular application shell, lazy routes,
  Material theme and service-worker registration.
- `ng-libs/family-quest/feature-shell` — responsive Material toolbar/navigation
  shell and local home view.
- `ng-libs/family-quest/data-access` — provider-neutral
  `FAMILY_QUEST_REPOSITORY` injection-token seam and deterministic
  `SyntheticQuestRepository` (synthetic data only).
- `ng-libs/family-quest/feature-quests` — lazy-loaded sample quests view
  consuming the data-access seam.
- `e2e/` + `playwright.config.mts` — Playwright mobile smoke journey configured
  as the `e2e` target of the `family-quest` project.

Future domain contracts, authentication and real persistence replace only the
repository implementation behind the injection token; UI tests and the local
vertical slice continue to use deterministic synthetic fixtures.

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
