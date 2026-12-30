# Family Quest R0 conditional cost model

Status: **conditional estimate — no resources provisioned and no billing
changes made**. Prepared for issue
[#244](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/244)
on 2026-12-25. Source documentation was accessed on 2026-12-25; page-update
dates are recorded so limits can be re-verified before any provisioning.

## Cost objective and assumptions

- **R0 target:** zero additional monthly operating cost for the Family Quest
  MVP while staying inside existing free allowances and existing subscription
  capacity.
- The repository can see the existing Bicep and deployment workflow, but not
  Azure subscription usage, billing account type, existing bandwidth
  consumption or Google account storage headroom. Those are **unverified**
  and must be checked by the owner before provisioning.
- No paid Azure service, paid API, paid AI capability, paid marketplace
  product, new cloud account or production deployment is authorized here.
- Synthetic fixtures and mock repositories in the repository are free and do
  not depend on any of the services below.

## Dated source constraints

All constraints were accessed on 2026-12-25. Page-update dates are shown with
each source.

- **Static Web Apps Free plan** ([Hosting plans](https://learn.microsoft.com/en-us/azure/static-web-apps/plans),
  updated 2026-01-23): $0 plan fee, 3 staging/preview environments per app,
  max app size 250 MB, 2 custom domains per app, managed Azure Functions API,
  preconfigured authentication only, no custom role assignment via function,
  no private endpoint, no SLA.
- **Static Web Apps quotas** ([Quotas](https://learn.microsoft.com/en-us/azure/static-web-apps/quotas),
  updated 2026-09-28): 100 GB included bandwidth per month **per
  subscription**; overage bandwidth unavailable on Free; 10 apps per
  subscription; preview environments 3 per app; total storage 500 MB across
  all environments and 250 MB per environment; 15,000 files; 2 custom domains
  per app; 25 invitation-based role assignments; serverless-function role
  assignment unavailable; request size limit 30 MB.
- **Static Web Apps pricing and overage** ([Static Web Apps pricing](https://azure.microsoft.com/en-us/pricing/details/app-service/static/),
  accessed 2026-12-25): Free plan is free; Standard is billed per app per
  month. Managed Functions are billed at Azure Functions Consumption rates.
  Exceeding the Free plan bandwidth quota means the site is not served (not an
  overage charge); Standard adds overage billing.
- **Managed Functions limits** ([API options](https://learn.microsoft.com/en-us/azure/static-web-apps/apis-overview),
  updated 2026-03-25; [Functions APIs](https://learn.microsoft.com/en-us/azure/static-web-apps/apis-functions),
  updated 2026-06-02): managed Functions support HTTP triggers/bindings only,
  run on the Consumption hosting plan, and do not support Durable Functions,
  managed identity, Key Vault references, App Service Authentication token
  management or out-of-SWA access. `/api` is the fixed route prefix; one
  backend type per environment; HTTP requests time out after 45 seconds;
  WebSockets are unsupported.
- **Managed Functions runtime** ([Supported languages and runtimes](https://learn.microsoft.com/en-us/azure/static-web-apps/languages-runtimes),
  updated 2026-10-02): supported managed API runtimes include Node.js 20
  (`node:20`) and Node.js 22 (`node:22`) on Linux with Functions 4.x. Node.js
  22 is the recommended pin; the workspace CI uses Node 24 only for builds/
  tests, not as the managed API runtime. Configure `platform.apiRuntime` in
  `staticwebapp.config.json` in the deployed output root.
- **Static Web Apps config limits** ([Configuration](https://learn.microsoft.com/en-us/azure/static-web-apps/configuration),
  updated 2026-03-25): `staticwebapp.config.json` max file size 20 KB and max
  50 distinct roles.
- **Custom domains** ([Custom domains](https://learn.microsoft.com/en-us/azure/static-web-apps/custom-domain),
  updated 2026-01-23; [Quotas](https://learn.microsoft.com/en-us/azure/static-web-apps/quotas),
  updated 2026-09-28): Free plan allows 2 custom domains per app with
  automatically renewing TLS certificates. An Azure DNS CNAME record can point
  a subdomain to the SWA default hostname; custom domains are not supported on
  preview environments.
- **Preview environments** ([Review pull requests](https://learn.microsoft.com/en-us/azure/static-web-apps/review-publish-pull-requests),
  updated 2026-03-25; [Preview environments](https://learn.microsoft.com/en-us/azure/static-web-apps/preview-environments),
  updated 2026-02-25): 3 preview environments per app on Free; lifecycle tied
  to PR and deleted when PR closes; preview URLs are publicly accessible even
  when the GitHub repository is private; previews are not geo-distributed.
- **Authentication** ([Authentication and authorization](https://learn.microsoft.com/en-us/azure/static-web-apps/authentication-authorization),
  updated 2026-01-23; [Custom authentication](https://learn.microsoft.com/en-us/azure/static-web-apps/authentication-custom),
  updated 2026-09-30; [Quotas](https://learn.microsoft.com/en-us/azure/static-web-apps/quotas),
  updated 2026-09-28): Free plan uses preconfigured providers GitHub and
  Microsoft Entra ID (the preconfigured Entra provider allows any Microsoft
  account to sign in unless a custom registration restricts the tenant).
  Custom OIDC/other providers require the Standard plan. Portal invitations
  are provider-specific (Entra email, GitHub username), valid up to 168 hours,
  and limited to 25 invitation-based assignments.
- **Bring-your-own functions** ([Bring your own functions](https://learn.microsoft.com/en-us/azure/static-web-apps/functions-bring-your-own),
  updated 2026-01-23): requires the Standard plan and is not supported in
  Static Web Apps pull request environments.
- **Azure Functions consumption billing** ([Azure Functions pricing](https://azure.microsoft.com/en-us/pricing/details/functions/),
  accessed 2026-12-25; [Consumption plan](https://learn.microsoft.com/en-us/azure/azure-functions/consumption-plan),
  updated 2026-12-04): Consumption plan includes a monthly free grant of
  1 million executions and 400,000 GB-s per subscription in pay-as-you-go
  pricing; the footnote states free grants apply only to paid, consumption
  subscriptions. A storage account is created by default per Functions app
  and is not included in the consumption free grant (managed Functions billing
  still needs verification against the actual subscription).
- **Application Insights / Log Analytics** ([Application Insights FAQ](https://learn.microsoft.com/en-us/azure/azure-monitor/app/application-insights-faq),
  updated 2026-11-05; [Logs cost](https://learn.microsoft.com/en-us/azure/azure-monitor/logs/cost-logs),
  updated 2026-09-21; [Data retention](https://learn.microsoft.com/en-us/azure/azure-monitor/logs/data-retention-configure),
  updated 2026-12-11): workspace-based Application Insights is billed through
  the Log Analytics workspace. The default pay-as-you-go Log Analytics tier
  includes 5 GB per month of free data ingestion per billing account.
  Analytics retention includes 31 days; Application Insights tables keep
  90 days at no charge by default; longer retention can incur charges.
- **Application settings and secrets** ([Application settings](https://learn.microsoft.com/en-us/azure/static-web-apps/application-settings),
  updated 2026-01-23; [Key Vault secrets](https://learn.microsoft.com/en-us/azure/static-web-apps/key-vault-secrets),
  updated 2026-01-23): SWA application settings are encrypted at rest and are
  copied to staging/preview and production environments by default;
  per-environment values exist via Azure CLI `--environment-name`. Key Vault
  references and managed identity are not available for managed Functions;
  Key Vault integration for bring-your-own Functions requires Standard and
  only applies to production, not staging.
- **User principal** ([Accessing user information](https://learn.microsoft.com/en-us/azure/static-web-apps/user-information),
  updated 2026-03-25): SWA passes signed-in user data to API functions in the
  base64-encoded `x-ms-client-principal` header with `identityProvider`,
  `userId`, `userDetails` and `userRoles` (no `claims` array); API functions
  must enforce authorization themselves.

## Existing repository and subscription capacity

The following is verified from repository files on `main` at `a9565fe` unless
marked unverified.

- **SWA resources:** `.github/workflows/deploy.yml` project-grouped CD deploys
  `blog`, `bb-score` and `bullet-journal` (3 apps). Free plan quota is 10 apps per
  subscription. Adding Family Quest uses 4 of 10 apps — within quota.
- **Bandwidth:** 100 GB/month included per subscription across apps. Existing
  consumption is not visible from the repository. Owner must verify current
  usage before provisioning. Free overage is unavailable, so exceeding the
  quota makes the site unavailable rather than billing overage.
- **App/preview environments:** existing deploy workflow enables PR previews
  and closes previews on PR close. Free plan permits 3 preview environments per
  app. One preview per open PR; avoid more than 3 concurrent previews for
  Family Quest, or queue/limit previews.
- **Static storage:** Free plan limits are 250 MB per environment, 500 MB
  across environments and 15,000 files per app. The planned Angular PWA shell
  is far below this, but final built artifact size must be measured in
  #247/#257. Verify built output and ensure private images are not bundled.
- **Custom domains / DNS:** existing `.biceps/main.bicep` and `_swa-rg.bicep`
  deploy per-app resources; `_dns-zone.bicep` writes a CNAME into the existing
  `peterjokumsen.com` zone in resource group `peterjokumsen-dns-rg`. Custom
  domain registration remains a documented manual portal step. Proposed
  subdomain is `family-quest.peterjokumsen.com` pending owner confirmation; do
  not create a duplicate DNS zone. Existing zone cost is pre-existing; CNAME
  incremental cost is $0 assuming no zone change.
- **Application Insights and Log Analytics:** `.biceps/_app-insights.bicep`
  creates a `PerGB2018` workspace with `retentionInDays: 30` and an Application
  Insights component with `RetentionInDays: 90` per app; no daily cap is
  configured in Bicep. A new per-app workspace/component would consume the
  shared 5 GB/month free ingestion allowance and retention settings. Set
  sampling and a daily cap before production; verify billing account allowance
  and effective retention.
- **Managed Functions:** SWA Free includes managed Functions. No API exists yet
  in the three deployed apps. Workspace CI Node 24 is a build/test runtime;
  managed API runtime must be pinned to `node:22`. Consumption billing has a
  conditional 1 million execution / 400,000 GB-s monthly subscription grant
  (eligibility must be verified).
- **GitHub Actions:** existing `ci-all.yml` and `deploy.yml` use standard
  GitHub-hosted runners on a public repository. No new paid runner or workflow
  service expected; affected-only runtime increases only.
- **Google Sheets/Drive:** offline read-only integration code and synthetic
  transports exist, but no live credentials are in the repository and live
  writes are not activated. A dedicated service account and existing Google
  account storage/quota are external to Azure; verify no paid Google plan or
  API is required before authorized integration/#258. ChatGPT manual
  processing requires no paid AI API or automated worker.

## Conditional monthly cost estimate (R0)

- **Static Web Apps Free resource — $0.** Condition: remains on Free sku and
  within app/preview/bandwidth/storage/domain quotas. What changes it: Standard
  plan (paid per app) if bandwidth, custom auth, custom roles via function,
  bring-your-own API, private endpoints or higher limits are required; Free
  bandwidth overage disables service instead of billing.
- **Managed Functions (Consumption) — $0 conditional.** Condition: subscription
  is eligible for the Consumption grant and combined subscription usage stays
  under 1M executions and 400,000 GB-s/month; no storage/network side charges
  appear in billing. What changes it: usage above the grant, or a subscription
  not eligible for the grant, produces pay-as-you-go charges and requires
  owner approval. Managed Functions currently use Consumption; Linux
  Consumption is documented as retiring 2028-09-30, so watch the platform
  lifecycle.
- **Application Insights / Log Analytics — $0 conditional.** Condition:
  combined ingestion across the billing account stays within the 5 GB/month
  free allowance and retention stays inside included periods; configure daily
  cap and sampling. What changes it: ingestion over 5 GB/month, extended
  retention beyond included periods, or additional tables/workspaces consuming
  the shared allowance.
- **Azure DNS — $0 incremental.** Condition: reuse existing
  `peterjokumsen.com` zone and add only the CNAME record. What changes it: new
  zone, extra domain or changing DNS provider; requires approval.
- **GitHub Actions / repository automation — $0 incremental.** Condition:
  public repository uses standard GitHub-hosted runners and existing secrets;
  no paid runner, marketplace app or extra service. What changes it: paid
  runners, private-repo minutes or new automation dependencies.
- **Google Sheets / Drive — $0 incremental if the existing account/storage
  plan already covers usage.** Condition: dedicated service account and
  existing private sheet/Drive storage stay within the owner's existing
  Google quota; no paid Google API or AI API. What changes it: purchasing
  Google storage/Workspace/API capacity or any paid AI API requires owner
  approval.
- **Total incremental monthly cost — $0 conditional.** Condition: all
  conditions above hold and the owner verifies current subscription
  usage/billing eligibility before provisioning. What changes it: any paid
  tier, exceeded free grant/allowance, paid API or unapproved resource.

## Guardrails and verification steps before any spend

- Before #247/#258 provisioning, the owner checks Azure Cost Management and
  Static Web Apps metrics for existing bandwidth, Functions grant eligibility,
  Log Analytics ingestion across the billing account and DNS zone state.
- Configure a Log Analytics daily cap and Application Insights sampling in
  #247 for the Family Quest resources, and keep preview deployments free of
  noisy or private telemetry.
- Keep private images out of the static app bundle; enforce size/type limits
  and caching in #253/#255, and verify the Windows/Linux managed Functions
  artifact and request stay within documented limits (30 MB request size,
  250 MB app/environment storage, 45-second request timeout).
- Limit concurrent PR previews to the Free plan's 3 environments and ensure the
  close-preview workflow includes Family Quest in #247.
- Track actual usage in #257/#258 and treat any non-zero recurring cost as a
  blocker requiring explicit owner approval.
- Deployment integration (#247) adds optional Bicep parameters
  `dailyQuotaGb` (validated string decimal mapped with `json()`, default
  `'-1'`) and `appInsightsSamplingPercentage` (integer, default `100`) that
  preserve existing apps; authorized Family Quest deployment passes
  `dailyQuotaGb=0.05` (0.05 GB/day, not rounded) and `50%` sampling. Live PR
  previews/cleanup remain disabled, and only a trusted `main` push in the
  protected `family-quest-production` environment can reach Azure credentials.
  No resources were provisioned; owner billing/quota verification and
  protected-environment authorization remain required before #258.
