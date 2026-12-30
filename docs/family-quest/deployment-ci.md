# Family Quest deployment and CI integration (F03 / #247)

Status: **offline/CI engineering under verification — live Azure provisioning, DNS/custom
domain verification, real API delivery and deployment remain disabled until
owner authorization under
[#258](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/258).**
Updated on 2026-12-25 for
[#247](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/247)
(parent epic [#239](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/239)),
reusing the architecture/free-tier guardrails from
[ADR-001](adr-001-free-tier-hosting-identity-api.md) ([#244](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/244)).
No live resources, credentials or deployments were created or changed; this is
not live readiness evidence.

## Workflow integration and fail-closed boundary

- The `CD` workflow listens for completion of `CI`, consumes only a successful
  run’s versioned affected-project manifest and skips a valid empty manifest.
  Preview cleanup is triggered independently inside CD on `pull_request_target`
  pull request close using trusted literal `main` code. Required check names
  are `Nx project checks 🧪` and `Repository checks 🔎`.
- **Family Quest static artifact validation:** CI's generic
  `build_artifacts` job has `contents: read` only and no Azure login or
  deployment credentials. It builds `staging` on pull requests or
  `production` on `main` pushes and applies the app's artifact policy from
  the deployment registry, including the credential-free packager.
- **Credential-bearing production job:** CD's `prepare_deployment` validates
  the originating trusted main push and selects eligible applications.
  Each project group calls `_deploy-project.yml`, whose conditional production
  job declares the registry environment and isolated credential profile.
  A gated application remains visible by name without entering the protected
  job; only a validated, authorized intent can select the registry's
  `family-quest-production` protected environment and separate credentials.
  The registry requires `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED`; live
  authorization is still withheld (the workflow does not supply it).
  Any future activation of this gate and cloud provisioning requires separate
  owner approval under #258, including protected-environment approval.
- **No first-preview resource assumption / no-resource failure:** on an
  authorized `main` push the protected job deploys Bicep first, then checks
  that `family-quest-static-web-app` exists before fetching the deployment
  token. A missing resource after authorized provisioning fails closed rather
  than assuming a hardcoded preview token exists.
- **Live PR previews disabled:** Family Quest is not deployed to live PR
  preview environments and has no PR credential path. Its project cleanup
  route remains disabled, so cleanup never targets unowned or hypothetical
  preview environments. The preview-capacity snapshot race cannot be triggered
  because no live Family Quest preview environment is created; future live
  preview activation remains a separate owner decision under #258.
- **Dry-run model tested:** `scripts/family-quest-deployment-gate.mjs` encodes
  gate, cleanup, preview-capacity and readiness decisions. Tests cover existing
  app pass-through, absent/unapproved/wrong-result gate denial, missing
  resource denial, disabled live previews/cleanup and single-line GitHub
  outputs. Workflow tests verify the main/ref/environment/variable credential
  boundaries and that existing apps remain in their project-grouped deployment
  routes.

## Synthetic preview isolation and artifact packaging

- `apps/family-quest/public/staticwebapp.config.json` configures SPA fallback to
  `/index.html` excluding `/api/*` and pins `platform.apiRuntime` to `node:22`.
- `scripts/family-quest-swa-artifact.mjs` prepares the deploy source:
  - validates `index.html`, `staticwebapp.config.json` (valid JSON, <=20 KB,
    SPA fallback/exclude, `node:22`) and rejects symlinks/credential-like files;
  - **preview target:** copies only `dist/apps/family-quest/browser`, explicitly
    excluding any `dist/apps/family-quest/api` artifact, and forbids an `api/`
    path inside static output. The preview serves only the synthetic local app
    built from deterministic fixtures; it has no API artifact or production
    app settings to read. No live Google secrets are present or passed;
  - **production target:** copies the same static output and, only if present
    later, packages `dist/apps/family-quest/api` as `api/` after the same
    forbidden-file checks. The API composition root exists locally with the
    request queue, but no live API host/deployment is activated yet (#248/#249/
    #258); the packaging seam was validated with a synthetic disposable temp API
    artifact/tests and production builds show 0 API bytes. SWA app settings
    preview-copy isolation remains an owner decision from ADR-001 before real
    Google credentials are attached;
  - enforces conservative limits (250 MiB / 15,000 files total per environment)
    and rejects forbidden names such as `.env*`, `local.settings.json`,
    `appsettings.json`, `credentials.json`, `service-account*`, `*.pem`,
    `*.key`, `*.p12`, `*.pfx`.
- **Measured local production/staging build:** 18 files, **923,593 bytes
  (~0.88 MiB)** static; 0 API files/bytes (real API deferred). Well below the
  Free plan 250 MB/environment and 15,000-file limits documented in
  [R0 cost model](r0-cost-model.md).

## Bicep reuse, DNS, fractional quota and cost guardrails

- Reuses `.biceps/main.bicep`, `_swa-rg.bicep`, `_static-web-app.bicep`,
  `_app-insights.bicep` and existing `_dns-zone.bicep`; adds only the existing
  CNAME pattern for subdomain `family-quest` in the existing
  `peterjokumsen.com` zone (no duplicate zone). Custom-domain registration
  remains the documented manual portal step. No general Bicep optimization is
  included (related #194).
- **Fractional quota representation:** Bicep/ARM typed integer parameters
  cannot represent `0.05`, and the Log Analytics
  `workspaceCapping.dailyQuotaGb` property accepts a JSON number. `dailyQuotaGb`
  is therefore a validated-length string parameter (`@minLength(1)`,
  `@maxLength(20)`, default `'-1'`) threaded through `main.bicep`,
  `_swa-rg.bicep` and `_app-insights.bicep`; `_app-insights.bicep` converts it
  with `json(dailyQuotaGb)`. Existing apps omit the parameter and receive the
  unchanged `-1` unlimited default. The authorized Family Quest deployment
  call keeps the exact CLI mapping `dailyQuotaGb=0.05` and
  `appInsightsSamplingPercentage=50` (integer percentage), bounding telemetry
  ingestion without rounding to 0, 1 or unlimited.
- **Offline contract coverage:** `scripts/family-quest-workflow.test.mjs`
  compiles all three Bicep modules with `az bicep build --stdout` and verifies
  the compiled parameter type (`string`, default `-1`), module pass-through and
  `[json(parameters('dailyQuotaGb'))]` property binding, plus the exact
  fractional CLI value. `az bicep lint` and build were run locally.
- No resources were deployed; owner must still verify subscription
  usage/free-grant eligibility and daily-cap behavior before #258.

## CI integration

- `ci-all.yml` keeps `Repository checks 🔎` and `Nx project checks 🧪` names.
  `test_and_lint` runs
  `pnpm run test:family-quest-deploy` and, only when `family-quest` is affected,
  verifies the preinstalled system Chrome (`google-chrome --version`) and runs
  `pnpm exec nx run family-quest:e2e`.
- The inferred `e2e-ci` atomized target requires Nx Cloud, which this workspace
  intentionally does not configure; **CI uses the in-project `e2e` target with
  `CI=true`**, which starts the production static `serve-static` target.
  Playwright uses the supported system Chrome channel (`channel: 'chrome'`);
  GitHub's Ubuntu 26.04 runner and this local host do not support Playwright
  1.51 bundled Chromium downloads (`PLAYWRIGHT_CHANNEL` remains an optional
  explicit override where a supported browser is installed).
- The mobile smoke reloads `/quests` directly to exercise SPA fallback via the
  static server, alongside existing home/quests navigation and synthetic content
  assertions.

## Validation evidence (local, 2026-12-25)

- `az bicep build --file .biceps/main.bicep --stdout`,
  `az bicep build --file .biceps/_swa-rg.bicep --stdout`,
  `az bicep build --file .biceps/_app-insights.bicep --stdout` and
  `az bicep lint --file .biceps/main.bicep` — passed (Bicep CLI 0.50.24).
- `actionlint .github/workflows/ci-all.yml .github/workflows/deploy.yml` —
  pending local re-run after workflow hardening (no workflow_dispatch; syntax
  and expression checks recorded in the PR handover).
- `pnpm run test:family-quest-deploy` — 22 tests passed (gate/cleanup/
  disabled preview/readiness, synthetic artifact seam/preview exclusion/secret+
  size checks, workflow branch/event/environment credential boundaries,
  compiled Bicep fractional contract).
- `pnpm exec nx run family-quest:build:production` and
  `pnpm exec nx run family-quest:build:staging` — passed; artifact script
  preview/production summaries `staticFiles: 18`, `staticBytes: 923593`,
  `apiBytes: 0`.
- `CI=true pnpm exec nx run family-quest:e2e` — 1 passed against
  `serve-static` production build using the preinstalled Chrome channel.
- `pnpm exec nx run family-quest:e2e` — 1 passed against local dev server.
- Affected lint/test/build and repo lint checks recorded in the PR/issue
  handover.

## Activation and deferred evidence

Before #258 activation: resolve ADR-001 owner decisions (identity providers,
invitation model, preview/secret isolation, R0 billing/quota verification,
subdomain/domain confirmation, Node 22 runtime/artifact limits); create/configure
the protected `family-quest-production` environment; verify Bicep parameter
effects and custom-domain step; then set
`FAMILY_QUEST_DEPLOYMENT_AUTHORIZED=true` only for the authorized rollout.

Live first provision, DNS/custom-domain validation, real API artifact/route
delivery, live preview deploy/cleanup against Azure, production credentials and
domain smoke remain **deferred to #258/M06** and must not be claimed from this
offline evidence. `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED` remains unset and no
cloud resources were created.

## Staging parity & build provenance (#334)

- **Main provenance:** `origin/main` head `5376a9f` (`CI` run `52458457369`);
  latest immutable `app-artifact-family-quest` CI artifact `18079293751` from
  run `52368875157` (`3c2b531`, 524,462 bytes).
- **Why live staging is not updated by CD:** `family-quest-production` has `0`
  GitHub deployments, `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED` is withheld, and
  `preview.enabled` is `false` in `.github/deployment/apps.json`. Any external
  staging URL is therefore outside CD automation and not updated on `main`
  pushes.
- **Repository mode parity:** `staging` (PR preview) and `production` (default
  build used by `serve-static` E2E) compile with `environment.ts`
  (`repositoryMode: 'synthetic'`) until #258 live API packaging is activated.
  `staging-local` swaps `environment.staging-local.ts` (`repositoryMode: 'http'`)
  and `HttpQuestRepository` fails closed without falling back to synthetic data.
  `FamilyQuestHomeComponent` injects `FAMILY_QUEST_DATA_MODE` so HTTP mode never
  displays the synthetic preview banner.
