# ADR-001: Family Quest free-tier hosting, identity and API architecture

- **Status:** Proposed / conditional — owner decisions required before live
  deployment; no provisioning or paid dependency authorized.
- **Date:** 2026-12-25
- **Issue:** [#244](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/244)
  (parent epic [#239](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/239))
- **Companion docs:** [R0 conditional cost model](r0-cost-model.md) and
  [docs index](README.md).

## Context

Family Quest is a private, invitation-only, mobile-first family quest tracker.
The public repository must contain only synthetic fixtures, no private family
records, identifiers, credentials or private assets. The MVP target is **R0
additional monthly operating cost**, with no paid services, APIs or production
deployment without owner approval. The canonical private specification
(Family Quest Living Specification v0.2) is not in this repository; open
questions below must be distinguished from agreed requirements until the owner
confirms them.

Existing infrastructure and CI conventions already provide a starting point:

- `.biceps/main.bicep` deploys per-app subscription-scope resources and calls
  `_swa-rg.bicep`, which creates one resource group per app, an Application
  Insights module, a Free Azure Static Web App and a CNAME in the existing
  `peterjokumsen.com` DNS zone (`peterjokumsen-dns-rg`).
- `.biceps/_static-web-app.bicep` creates the `Free` SKU, enables staging
  environments and GitHub config-file updates, and injects Application
  Insights settings.
- `.biceps/_app-insights.bicep` creates a `PerGB2018` Log Analytics workspace
  with 30-day retention and an Application Insights component with 90-day
  retention; no daily cap is configured.
- `.github/workflows/deploy.yml` builds affected apps, deploys PR previews to
  SWA, deploys Bicep only on `main`, fetches the SWA token through Azure CLI
  and closes previews when a PR closes. It currently covers `blog`,
  `bb-score` and `bullet-journal`, and has no protected production environment
  approval gate.
- `.github/workflows/ci-all.yml` runs repository lint and affected lint/test;
  E2E is currently a local/project command, not a required CI job.

## Decision

Adopt **Azure Static Web Apps Free + managed Node.js 22 Functions API** as the
conditional MVP hosting candidate, reusing the existing Bicep and deploy
workflow patterns. This is a planning decision only: **no resources are
provisioned by #244**, and live deployment/Google integration stays blocked
until the owner decides the items in "Open decisions and blockers".

The application remains split at the repository seam:

- The Angular PWA static shell from #245 is bundled and served from SWA.
- The API lives under `/api` as managed Functions (Node.js 22 pinned via
  `platform.apiRuntime` in `staticwebapp.config.json`).
- Synthetic fixtures and `FAMILY_QUEST_REPOSITORY` remain the local/preview
  implementation. Google Sheets/Drive persistence is introduced only in
  owner-authorized integration work (#248/#249/#258).
- The backend owns authorization on every API request. The static client
  never contains private family data, credentials or image bytes.

### Options compared

- **A. SWA Free + managed Functions + preconfigured auth** — _Recommended
  conditionally_ for the local-to-MVP path, subject to owner gates.
  - Reuses existing Free Bicep/DNS/deploy path; no new Azure service; fits R0
    when quotas hold; `/api` provides integrated security without CORS setup.
  - Free plan only supports preconfigured GitHub/Microsoft Entra ID; no custom
    roles via function; managed Functions are HTTP-only, 45-second timeout, no
    managed identity or Key Vault references; app settings are copied to
    previews; limits include 3 preview environments, 250 MB app storage,
    30 MB request size and 100 GB/month subscription bandwidth.
- **B. SWA Standard** — _Rejected for R0; escalation option if identity or
  secret-isolation requirements demand it._
  - Adds custom OIDC/auth registrations, custom roles via function,
    bring-your-own Functions, higher limits, SLA, private endpoints and more
    preview environments.
  - Paid per app per month plus usage/overage; violates R0 without explicit
    owner approval.
- **C. SWA Free static + separate external API** — _Not recommended for MVP._
  - Could host the API elsewhere free or paid, but SWA Free does not support
    bring-your-own APIs (Standard only), so `/api` integration is lost.
  - Needs separate API hosting, CORS, secrets, billing and another service;
    likely non-R0.
- **D. Local synthetic mocks only** — _Correct current state; remain unblocked
  while decisions are open._
  - Fully R0, no cloud provisioning; validates flows/tests safely.
  - No live MVP acceptance or real private data; does not satisfy #258.

### Managed API runtime and size constraints

- Pin managed API runtime to **Node.js 22** (`platform.apiRuntime: "node:22"`)
  in the deployed `staticwebapp.config.json` output root. Node.js 20 is also
  documented as supported; Node.js 24 is the workspace CI build runtime and is
  not listed as a managed API runtime.
- Managed Functions supports **HTTP triggers/bindings only**, exposes `/api`,
  has a **45-second request limit**, and does not support WebSockets, Durable
  Functions, managed identity, Key Vault references or App Service Auth token
  management. Long batch/sync work must be bounded, chunked or moved to the
  manual queue design (#259/#262) rather than exceeding request limits.
- Static web app limits relevant to this design: **30 MB request size**,
  **250 MB max app size / per-environment storage**, **500 MB total storage
  across environments**, **15,000 files**, **20 KB** `staticwebapp.config.json`
  size and at most **50 distinct roles**. Official docs do not state a separate
  image-response byte quota; community reports mention a ~250 MB Functions
  artifact limit that must be verified during #247/#257. Keep static bundles
  small, keep private images out of static assets, and enforce image type/size
  limits in #253/#255.

### Identity and invitation flow

Free plan preconfigured providers are **GitHub** and **Microsoft Entra ID**:

- Microsoft Entra ID exposes an email address; the preconfigured provider
  allows any Microsoft account to sign in unless a custom registration
  restricts the tenant (custom registration requires Standard).
- GitHub exposes a username rather than an email address.
- The two intended admin account types have **not been verified** from this
  repository or private spec. Mixed Microsoft + GitHub admins are supported by
  the two preconfigured providers when the application allowlist handles both.
  If either intended admin requires a Google/personal email-only sign-in or
  another OIDC provider, **Free preconfigured auth cannot satisfy that
  requirement**; moving to Standard custom auth or an owner-approved alternate
  flow is required. This blocks live deployment, not local mocks.
- Free portal invitations are provider-specific (Entra email, GitHub
  username), expire after at most 168 hours (7 days), and have a limit of 25
  invitation-based role assignments. They are managed manually in Azure and
  do not provide app-owned hashed/revocable token lifecycle or audit semantics
  required for invitations in #249.
- **Recommended flow for #249:** use SWA preconfigured auth only to establish a
  verified identity; keep membership, roles, invitation tokens (hashed,
  recipient-bound, expiring and revocable) and audit records in the backend
  data store. APIs must deny by default and authorize against those records.
  SWA route rules can require the built-in `authenticated` role for the static
  shell, but no sensitive data lives in static assets; every data/image API
  call verifies the caller inside the function.
- The API reads `x-ms-client-principal` (base64 JSON with `identityProvider`,
  `userId`, `userDetails`, `userRoles`; no `claims`). It must reject missing or
  anonymous principals, bind allowlisted admins by provider + stable `userId`
  (remember `userId` is per-app and changes if a user is removed and re-added),
  never trust client-supplied role/identity headers, and log auth failures
  without personal data. `/.auth/me` is a client hint only, not an
  authorization decision.

### Domains and preview environments

- Reuse the existing `peterjokumsen.com` DNS zone in `peterjokumsen-dns-rg`;
  add only the CNAME through `_dns-zone.bicep`. Do not create a duplicate DNS
  zone. Proposed subdomain is `family-quest.peterjokumsen.com` pending owner
  confirmation. Custom domain registration remains the documented manual step
  in `.biceps/main.bicep`; Free supports 2 custom domains per app and automatic
  renewing TLS certificates.
- PR preview environments are limited to 3 per app, cannot use custom domains,
  and are **publicly accessible even when the repository is private**. Previews
  must serve synthetic mock data only, contain no real Google credentials and
  never expose private family content. The workflow already deletes previews
  on PR close, but its `close` matrix must add Family Quest in #247 and
  concurrent previews should be capped at 3.

### Secrets, credentials and preview isolation

- **Deployment identity:** reuse existing GitHub OIDC secrets
  (`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`) with no
  long-lived Azure password. The SWA deployment token is fetched at deploy time
  through Azure CLI and masked; keep workflow permissions minimal. Wrap
  production deployment in a protected GitHub Environment requiring owner
  approval in #247/#258 before any live secret is attached.
- **Google integration (future #248/#258):** create a dedicated service account
  only at authorized integration time with least privilege — Sheets editor on
  the single intended private sheet, Drive viewer on the allowed folder only.
  Keep the service account key out of git, client bundles, logs, test fixtures,
  previews and public artifacts. Store it only in owner-approved production
  secret storage, rotate/revoke on exposure or scheduled cadence, and document
  a revocation runbook. No real Google secrets are needed for local mocks.
- **Free-plan secret-isolation blocker:** SWA application settings are encrypted
  at rest but **copied to staging/preview and production environments by
  default** (per-environment overrides exist via `az staticwebapp appsettings
--environment-name`). Managed Functions on Free do not support Key Vault
  references or managed identity. Therefore, putting a production Google
  service account in SWA application settings creates a real risk that public,
  untrusted PR preview API code can read or misuse it. **Do not store real
  Google credentials in SWA app settings while untrusted PR previews can run
  API code.** Before live Google integration, the owner must approve one of:

  - a preview-isolation design where PR previews deploy only the synthetic
    static shell (no API artifact/credential) and production secrets are
    injected only into a production-only path that previews cannot access;
  - a Standard/BYO Functions design with production-only Key Vault secret
    references (paid, and BYO is not supported in SWA previews); or
  - deferring live Google integration while local mocks remain the vertical
    slice.

  This blocks live integration, not #245/#246 local work.

### Rollout and rollback

- **G0 Local mocks (#245/#246):** PWA shell, synthetic data, repository seam,
  tests. Exit: local checks pass; no cloud resources or secrets. **Current
  state.**
- **G1 Architecture approval (#244):** owner confirms admin account
  types/providers, R0 billing eligibility, subdomain, invitation model,
  preview/secret isolation. Exit: all open decisions below resolved or
  explicitly deferred; no provisioning.
- **G2 CI/deployment integration (#247):** add app to affected build/deploy/
  cleanup matrices, Bicep build/lint, static web app config/API runtime,
  preview isolation, protected production gate and docs; validate via dry-run/
  lint/build. Exit: Bicep build/lint, workflow lint and affected checks pass;
  previews static synthetic only; no live secrets.
- **G3 Authorized integration (#248/#249/#251/#253/#255):** disposable private
  test sheet/service account, invitation flow, repositories, audit/assets APIs,
  mock/contract tests, then owner-authorized disposable live checks. Exit:
  least-privilege account verified; no secrets in previews/artifacts; contract
  tests pass; owner approves real integration.
- **G4 Operational validation & provisioning (#257/#258):** owner-authorized
  provisioning of approved Free resources, domain, secure production secrets,
  both real admin journeys and cost/usage measurements. Exit: acceptance
  evidence, measured R0 compliance, rollback/recovery runbook verified, both
  admins accept.

**Rollback strategy:**

- **App rollback:** redeploy the previous known-good `main` build through the
  existing SWA deployment path; Bicep is idempotent for the per-app resource
  group.
- **Secret incident:** revoke/rotate the Google service account key, remove the
  production application setting, redeploy and audit logs; keep synthetic mocks
  available without cloud credentials.
- **Domain/resource rollback:** remove the CNAME/domain mapping or, with explicit
  owner approval, delete the Family Quest resource group
  (`family-quest-swa-rg`) and its Application Insights/workspace resources.
- **Data recovery:** durable domain data lives in the private Google Sheet/Drive
  with revision history and backup/export (#248/#251); Azure does not hold
  primary family data, so deleting Azure resources does not delete family
  records. Never delete the private sheet/Drive content as an Azure rollback.
- **Cost guardrail:** configure Application Insights sampling/daily cap in #247,
  review usage before production, and stop/rollback any resource that would
  produce a non-zero recurring charge without owner approval.
- **Preview cleanup:** close PR preview environments (including the new app) on
  PR close; cap previews at 3 concurrent environments.

## Google integration authentication strategy (JSON-key, #258)

- **Decision:** Use a Google service account JSON key (`GOOGLE_SERVICE_ACCOUNT_JSON`) read **exclusively from backend configuration**, never from the client bundle, git, fixtures or previews.
- **Injectable auth:** `GoogleSheetsProvider` and `GoogleDriveProvider` accept an injectable authentication factory so tests can substitute credential-free mocks; production wiring resolves the JSON from backend env only.
- **Environment isolation:** staging and production use independently configured service accounts with least privilege (Sheets editor on the single private sheet; Drive viewer on the allowed folder only). A key configured for the wrong environment returns a generic HTTP 500 and never silently falls back to mocks.
- **Missing/invalid credentials:** return generic HTTP 500. No mock fallback in any environment that has live credentials configured; credential-free mocks remain available only for normal development and CI.
- **Local integration:** explicit staging-only mode via `FAMILY_QUEST_REPOSITORY=google-staging` (requires valid staging credentials); default `mock` keeps CI credential-free.
- **Secret protection:** `.gitignore` patterns, staged-file checks and CI secret scanning guard private keys.
- **Cost:** no change to R0 target; Google APIs remain within free quota for the private sheet/folder.

## Open decisions and blockers (owner action required)

These items block **live deployment**, not local synthetic development:

- **Admin account types/providers:** confirm both intended admins can sign in
  with GitHub or Microsoft accounts supported by Free preconfigured auth. If
  either needs Google/other OIDC or tenant restriction, Free is insufficient
  and Standard/alternate flow must be approved.
- **Invitation model:** confirm whether app-managed invitation/membership
  records in Sheets/API (recommended for #249 hashed/revocable/expiring
  invitations) are acceptable, or whether portal-managed invitations are
  required (limited to 7 days/25 invitations, provider-specific and no
  function role assignment on Free).
- **Preview/secret isolation:** approve the design that keeps real Google
  credentials out of SWA application settings copied to public PR previews
  (or approve a safer paid/alternate architecture).
- **R0 billing verification:** confirm Azure Functions Consumption free-grant
  eligibility, existing subscription bandwidth/ingestion usage, effective
  Log Analytics retention/free allowance and Google storage/quota headroom.
- **Domain and provisioning:** confirm the subdomain (`family-quest` assumed),
  manual custom-domain registration step, and that no provisioning happens
  until #258 owner authorization.
- **Managed runtime/size verification:** confirm Node.js 22 runtime support in
  the target region and validate built API/static artifact sizes against
  documented limits during #247/#257; official docs do not publish a separate
  image response size quota.

## Sources

All sources accessed 2026-12-25; page-update dates are recorded in
[R0 cost model](r0-cost-model.md#dated-source-constraints). Key references:

- Azure Static Web Apps hosting plans, quotas, pricing, custom domains,
  preview/review environments, configuration, authentication, application
  settings, key vault and user information documentation on Microsoft Learn.
- Azure Static Web Apps API overview, Azure Functions APIs, bring-your-own
  Functions and supported languages/runtimes documentation on Microsoft Learn.
- Azure Functions Consumption plan and Azure Functions pricing page.
- Azure Monitor Application Insights FAQ, Log Analytics cost and retention
  documentation on Microsoft Learn.
