# Family Quest deployment and CI integration (F03 / #247)

Status: **offline/CI engineering complete — live Azure provisioning, DNS/custom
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

- Existing `.github/workflows/deploy.yml` now runs CD only after a successful
  CI run and consumes the versioned affected-project manifest. Preview cleanup
  remains independently triggered on pull request close. Required check names
  are `Nx project checks 🧪` and `Repository checks 🔎`.
- **Family Quest static artifact validation:** `validate_family_quest` has
  `contents: read` only, no `id-token: write`, no Azure login and no secrets.
  It builds `staging` on pull requests or `production` on `main` pushes and
  runs `scripts/family-quest-swa-artifact.mjs` with target `preview` (PRs) or
  `production` (push). PRs can validate the synthetic browser artifact but
  cannot retrieve deployment credentials or tokens.
- **Credential-bearing production job:** `deploy_family_quest` runs only when
  `github.event_name == 'push'`, `github.ref == 'refs/heads/main'` and
  `vars.FAMILY_QUEST_DEPLOYMENT_AUTHORIZED == 'true'`. The job itself declares
  `environment: family-quest-production` (protected approval environment) and
  is the only Family Quest job with `id-token: write`, Azure OIDC login, SWA
  token lookup or `az deployment sub create`. Its gate script executes only on
  trusted `main` code inside that protected environment. With the variable
  absent/false (default) the job is skipped; without environment approval it
  waits before any step or credential can run.
- **No first-preview resource assumption / no-resource failure:** on an
  authorized `main` push the protected job deploys Bicep first, then checks
  that `family-quest-static-web-app` exists before fetching the deployment
  token. A missing resource after authorized provisioning fails closed rather
  than assuming a hardcoded preview token exists.
- **Live PR previews disabled:** Family Quest is not deployed to live PR
  preview environments and has no PR credential path. `close` intentionally
  excludes `family-quest`, so cleanup never targets unowned or hypothetical
  preview environments. The preview-capacity snapshot race cannot be triggered
  because no live Family Quest preview environment is created; future live
  preview activation remains a separate owner decision under #258.
- **Dry-run model tested:** `scripts/family-quest-deployment-gate.mjs` encodes
  gate, cleanup, preview-capacity and readiness decisions. Tests cover existing
  app pass-through, absent/unapproved/wrong-result gate denial, missing
  resource denial, disabled live previews/cleanup and single-line GitHub
  outputs. Workflow tests verify the main/ref/environment/variable credential
  boundaries and that existing apps remain in their automatic matrices.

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
    forbidden-file checks. The real API is **not implemented yet** (#248/#249);
    the packaging seam was validated with a synthetic disposable temp API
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
