# Family Quest deployment and CI integration (F03 / #247)

Status: **offline/CI engineering complete — live Azure provisioning, DNS/custom
domain verification, real API delivery and deployment remain disabled until
owner authorization under
[#258](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/258).**
Prepared on 2026-12-25 for
[#247](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/247)
(parent epic [#239](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/239)),
reusing the architecture/free-tier guardrails from
[ADR-001](adr-001-free-tier-hosting-identity-api.md) ([#244](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/244)).
No live resources, credentials or deployments were created or changed; this is
not live readiness evidence.

## Workflow integration and fail-closed gate

- Existing `.github/workflows/deploy.yml` stages/matrices now include
  `family-quest` in both deploy (`sub_domain: family-quest`) and preview cleanup.
  Existing apps keep their automatic behavior and required check names remain
  `Test & lint 🧪` and `Lint 🔎`.
- **Explicit owner gate:** `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED` repository
  variable must equal `true`, **and** the new `authorize_family_quest` job uses
  the protected `family-quest-production` GitHub Environment. With the variable
  absent/false (default), that job is skipped and every Family Quest Azure step
  (login, token lookup, Bicep deployment, SWA deploy and preview cleanup) is
  skipped. Before activation the owner must configure the environment with
  required reviewers and set the variable only after #258 authorization.
- **No first-preview resource assumption:** after authorized Azure login, a
  Family Quest resource-existence preflight checks
  `family-quest-static-web-app` in `family-quest-swa-rg`. If the resource is
  missing, the workflow records a notice and skips token lookup/deploy/cleanup
  instead of assuming it exists. Authorized `main` pushes create the resource
  through Bicep before the same run's resource check.
- **Preview cap:** authorized Family Quest PR previews query existing
  environments and allow at most 3 concurrent previews (`production` excluded);
  an existing environment for the same PR may be updated. Other apps are not
  changed by this check.
- **Dry-run model tested:** `scripts/family-quest-deployment-gate.mjs` encodes
  gate, cleanup, preview-capacity and readiness decisions. Tests cover existing
  app pass-through, absent/unapproved gate denial, missing resource denial,
  preview cap/update behavior and single-line GitHub outputs.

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
- **Measured local production/staging build:** 18 files, **903,906 bytes
  (~0.86 MiB)** static; 0 API files/bytes (real API deferred). Well below the
  Free plan 250 MB/environment and 15,000-file limits documented in
  [R0 cost model](r0-cost-model.md).

## Bicep reuse, DNS and cost guardrails

- Reuses `.biceps/main.bicep`, `_swa-rg.bicep`, `_static-web-app.bicep`,
  `_app-insights.bicep` and existing `_dns-zone.bicep`; adds only the existing
  CNAME pattern for subdomain `family-quest` in the existing
  `peterjokumsen.com` zone (no duplicate zone). Custom-domain registration
  remains the documented manual portal step. No general Bicep optimization is
  included (related #194).
- Added optional `dailyQuotaGb` (`int = -1`, unlimited) and
  `appInsightsSamplingPercentage` (`int = 100`) parameters through `main.bicep`
  and `_swa-rg.bicep` into `_app-insights.bicep`. Defaults preserve existing
  apps' behavior; the authorized Family Quest deployment call passes
  `dailyQuotaGb=0.05` and `appInsightsSamplingPercentage=50` to bound telemetry
  ingestion inside the R0 shared allowance. No resources were deployed; owner
  must still verify subscription usage/free-grant eligibility and daily-cap
  behavior before #258.

## CI integration

- `ci-all.yml` keeps `Lint 🔎` and `Test & lint 🧪` names. `test_and_lint` runs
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

- `az bicep build --file .biceps/main.bicep --stdout` and
  `az bicep lint --file .biceps/main.bicep` — passed (Bicep CLI 0.50.24).
- `actionlint .github/workflows/ci-all.yml .github/workflows/deploy.yml` —
  passed; YAML parsed successfully.
- `pnpm run test:family-quest-deploy` — 21 tests passed (gate/cleanup/capacity/
  readiness, synthetic artifact seam/preview exclusion/secret+size checks,
  workflow/config/Bicep assertions).
- `pnpm exec nx run family-quest:build:production` and
  `pnpm exec nx run family-quest:build:staging` — passed; artifact script
  preview/production summaries `staticFiles: 18`, `staticBytes: 903906`,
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
delivery, preview deploy/cleanup against Azure, production credentials and
domain smoke remain **deferred to #258/M06** and must not be claimed from this
offline evidence.
