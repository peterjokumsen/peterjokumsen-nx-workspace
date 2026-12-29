# Family Quest

Family Quest is a mobile-first, invitation-only family quest tracker. This
workspace contains the Angular application and shared contracts; synthetic
fixtures are used for local development — no private family records,
identifiers, credentials or assets belong in this public repository.

ChatGPT maintains canonical family content in private Google Sheets/Drive.
The application is a private authenticated reader and request submission UI:
all quest/content changes (create/edit/start/complete/dispute/resolve/revert and
profile edit) are queued in the `Requests` sheet for manual processing. The app
never directly mutates canonical content.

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

# mobile smoke & visual baseline E2E (uses system Chrome; CI uses static server)
pnpm exec nx run family-quest:e2e
CI=true pnpm exec nx run family-quest:ci-e2e
node scripts/ci/e2e-evidence.mjs stage --project family-quest

# deployment gate/artifact dry-run checks and local dev tooling tests
pnpm run test:family-quest-deploy
```

## Staging-only local development (#314)

Default development, production/staging static builds and CI remain synthetic
and credential-free. The explicit `staging-local` Angular configuration swaps
only the data source to the same-origin HTTP repository (`/api`) served through
the dev proxy at `http://127.0.0.1:4200`; the backend runs on loopback with
read-only Google Sheets/Drive scopes, canonical v3 runtime verification and the
verified repository. Local staging is loopback-only, non-cacheable, write
disabled and fails closed on missing, malformed, wrong-environment, production
or untrusted configuration. Browser code never receives Google credentials or
direct provider access.

One-time setup stores the existing staging service-account JSON key outside the
worktree with `0600` permissions, writes the explicitly gitignored
backend-only `.env.local` (see `.env.local.example`) and an external trusted
staging allowlist at `~/.config/family-quest/staging-trust.json`. Startup and
configuration errors are actionable but redacted. If the staging workbook is
still the legacy 17-tab layout it fails closed at runtime verification without
migrating or fabricating data; ChatGPT performs the owner-authorized schema
reconciliation described in
[`docs/family-quest/schema-reconciliation.md`](../../docs/family-quest/schema-reconciliation.md).
See
[`docs/family-quest/operations-runbook.md`](../../docs/family-quest/operations-runbook.md)
for setup/start/stop, troubleshooting and offline-vs-live limits.

## Deterministic visual baseline (#337)

```bash
# run mobile/desktop/tablet/narrow visual coverage locally
CI=true pnpm exec nx run family-quest:ci-e2e
# validate and summarize staged evidence
node scripts/ci/e2e-evidence.mjs stage --project family-quest
```

The baseline spec exercises `/home`, `/quests`, `/guild`, `/settings` across
mobile (`390x844`), tablet (`768x1024`), desktop (`1280x800`) and narrow
(`320x720`) viewports, light/dark/system themes and RPG/cartoon/pixel artwork
styles. It also covers SPA reload/back/forward, skip-link focus, unknown-route
fallback, quest request states, guild editor/pending/failed states, settings
preferences and V3 request-only semantics using synthetic fixtures only.

Screenshots are written under
`dist/e2e-evidence/family-quest/screenshots/family-quest/<device>/<state>.png`
and `expected-coverage.json` uses the `ci-reporting` `v0.4.1` `{ "expected":
[...] }` scenario shape. To add a screen or state, extend
`e2e/visual-baseline.spec.ts` and capture through `captureScreenshot(page,
device, state, theme)` so the screenshot and expected-coverage entry stay in
sync; keep state names unique and encode theme/art style in the state name when
capturing multiple variants. The stable comparison key is
`family-quest/<device>/<state>`; renaming an existing key is a deliberate
baseline-change decision, not a refactor. Never add fixed sleeps, private data
or external assets.

Deferred E2E states: empty Home/Quests/Guild views, the disputed quest status,
applied/completed request variants, loading/error/unavailable-asset screens and
unknown routes beyond the `/unknown-route` fallback are covered by component
unit tests today because the deterministic synthetic preview fixture does not
yet expose them. Add synthetic fixtures before capturing them here rather than
inventing UI or private data.

## Artwork provenance (#339)

Bundled artwork under `public/art/` (`hero-hearth.svg`, `quest-scroll.svg`,
`guild-banner.svg`) is original synthetic placeholder artwork created for this
repository. No third-party images, hotlinks, tracking or paid image services
are used, and live private assets remain behind the authenticated asset
registry/resolver work tracked by #253/#256. Decorative artwork uses descriptive
alt text or `aria-hidden`, while missing private assets fall back to bundled
synthetic placeholders.

## Structure

- `apps/family-quest` — standalone Angular application shell, lazy routes,
  Material theme and service-worker registration.
- `ng-libs/family-quest/feature-shell` — responsive shell/navigation, Home
  overview with pending request count, Guild request-based profile editing with
  pending/failed indicators, and accessible display preferences persisted only
  as non-sensitive local choices.
- `ng-libs/family-quest/data-access` — provider-neutral
  `FAMILY_QUEST_REPOSITORY` seam, synthetic repository (with synthetic pending
  request persistence) and same-origin HTTP request/read adapter.
- `ng-libs/family-quest/feature-quests` — quests view with request actions for
  create/start/complete/dispute/resolve/edit/revert, pending/failed badges,
  revision history and request inbox/refresh.
- `e2e/` + `playwright.config.mts` — Playwright mobile/desktop journey covering
  navigation, request submission, unchanged canonical display, pending
  indicators across reload, preferences persistence and responsive bounds.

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
family content; private data is never cached for offline use.

## Private specification and playbooks

Repository delivery follows `AGENTS.md` and the canonical playbooks under
`.agents/workflows/` (see
[`docs/AGENT_PLAYBOOKS.md`](../../docs/AGENT_PLAYBOOKS.md)).
