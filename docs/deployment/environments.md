# GitHub Environment authorization for CD

The deployment registry (`.github/deployment/apps.json`) is the sole source of
trusted GitHub Environment names. Every environment name is fixed to
`<project>-<operation>` where `<operation>` is one of `preview`, `staging`,
`cleanup` or `production`. Workflows never derive environment names from pull
request titles, branches, manifests or matrices.

## Allowlisted environment map

| Project                     | `preview`                | `staging` (reserved)     | `production`                          | `cleanup`                |
| --------------------------- | ------------------------ | ------------------------ | ------------------------------------- | ------------------------ |
| Blog                        | `blog-preview`           | `blog-staging`           | `blog-production`                     | `blog-cleanup`           |
| Baseball Score (`bb-score`) | `bb-score-preview`       | `bb-score-staging`       | `bb-score-production`                 | `bb-score-cleanup`       |
| Bullet Journal              | `bullet-journal-preview` | `bullet-journal-staging` | `bullet-journal-production`           | `bullet-journal-cleanup` |
| Family Quest                | not enabled              | not enabled              | `family-quest-production` (protected) | not enabled              |

`staging` mappings are registered as reserved allowlisted names only; no
application has an authorized live staging deployment target today, so no
`<project>-staging` environment is created or used by a job. Family Quest's
existing protected `family-quest-production` environment, isolated credentials
and disabled live PR previews/cleanup are preserved unchanged.

## Azure Static Web App resource targets

GitHub Environment names are authorization and OIDC-federation identifiers, not
Azure resources or SWA environment names. Each registered application owns one
existing Azure Static Web App and resource group (`<app>-static-web-app` in
`<app>-swa-rg`). Preview, cleanup and production operations for that application
all resolve through the trusted registry to that same existing resource:

- Pull request preview deployments target the app's native Azure Static Web App
  preview environment identified by the canonical positive pull request number
  while running under the app's GitHub `<app>-preview` environment.
- Production deployments target the same SWA's `production` environment while
  running under the app's GitHub `<app>-production` environment.
- Cleanup targets only the canonical pull request number environment under the
  app's GitHub `<app>-cleanup` environment.

The registry requires an explicit production resource mapping matching the
application's own existing resource and resource group. It rejects missing or
foreign mappings, preview resource overrides, cross-application resource or
resource-group sharing, non-positive pull request identifiers, and production
targets for pull request operations. No additional preview SWA resource or
resource group is created.

## Required pre-configuration (owner action)

Before migration to the project-grouped CD workflows, create and configure these
environments in **Settings → Environments** (public-repository native
environments remain near-R0):

- `blog-preview`, `bb-score-preview`, `bullet-journal-preview` — automatic;
  no approvers, no wait timer.
- `blog-cleanup`, `bb-score-cleanup`, `bullet-journal-cleanup` — automatic;
  no approvers, no wait timer, so approval policy cannot strand previews.
- `blog-production`, `bb-score-production`,
  `bullet-journal-production` — automatic by default; optional owner
  approval/branch restrictions can be added independently per environment.
- `family-quest-production` — **preserve existing protection rules**; do not
  relax reviewers, branch restrictions or wait timers.

Do not rely on GitHub implicitly creating an environment when a job first
references it; implicitly created environments have no protection rules. Verify
each environment exists and has the required protection configuration with the
preflight command:

```bash
node scripts/deployment/route-deployment.mjs preflight
```

The command reads the public GitHub Environments API
(`/repos/peterjokumsen/peterjokumsen-nx-workspace/environments`) and fails
closed when:

- a required environment is missing (so CD fails before any credential-bearing
  job can implicitly create an unprotected environment);
- a cleanup environment has required reviewers or a wait timer, because
  cleanup must stay automatic and must not be stranded by an approval policy;
- the protected `family-quest-production` environment has lost its required
  reviewer protection;
- a custom deployment branch policy excludes `main`; or
- the GitHub API returns an error (including authorization or rate-limit
  failures — these are never reported as verified configuration).

Preview, staging and production environments may use default automatic
execution or owner-configured approvals; owner protection changes belong in
Settings > Environments and never require workflow edits. The command also
lists `requiredEnvironments`, `reservedEnvironments` and the OIDC subject
prefix per application. `createDeploymentRoutes` and `createCleanupRoutes` fail
closed if a mapping is missing, unknown or does not match the exact
`<project>-<operation>` allowlist, and denied jobs never resolve an
environment, request approval or access secrets.

## Credentials and Azure OIDC

Declare secrets at the **environment scope** only. Caller workflows pass only
the non-secret environment-derived secret _names_
(`<ENVIRONMENT>_AZURE_CLIENT_ID`, `<ENVIRONMENT>_AZURE_TENANT_ID`,
`<ENVIRONMENT>_AZURE_SUBSCRIPTION_ID`, with hyphens converted to underscores)
as reusable-workflow inputs; no Azure secret values are forwarded from callers.
Each credential-bearing job declares its GitHub Environment and resolves
`secrets[<input secret name>]` directly inside that job. Missing environment
secrets resolve empty and fail closed via `scripts/deployment/credentials.mjs`
before Azure login. Never use `secrets: inherit`, pass secret values from
callers, or create repository/organization-level secrets named `AZURE_*`,
`FAMILY_QUEST_AZURE_*` or the matrix environment secret names. Every enabled
project/operation uses a distinct environment-bound Azure identity and
environment-scoped secret names. Cross-application isolation is enforced by
registry validation and least-privilege RBAC: an identity for one application
must never have permissions on another application's SWA resource or resource
group, and Family Quest remains isolated on its own protected environment.

Adding a GitHub Environment to a job changes the Azure federated credential
subject claim from `repo:peterjokumsen/peterjokumsen-nx-workspace:ref:refs/heads/main`
to:

```text
repo:peterjokumsen/peterjokumsen-nx-workspace:environment:<environment-name>
```

Issuer: `https://token.actions.githubusercontent.com`
Audience: `api://AzureADTokenExchange`

An Azure Static Web Apps deployment token is scoped to the whole SWA resource,
not to an individual preview or production environment. Within one application,
a preview identity that can retrieve the deployment token can therefore deploy
to that application's production environment if trusted code or credentials are
compromised. Azure RBAC and deployment tokens do not provide an intra-app
preview-to-production boundary when both operations intentionally share the
same existing SWA resource. This residual risk is mitigated by trusted
main-branch workflow/scripts, strict route and operation bindings, distinct
environment-bound OIDC identities and environment-scoped secrets, least
privilege RBAC, absence of repository-level secret fallback and owner
acknowledgment before live cutover; it is not claimed to be an Azure-enforced
isolation boundary.

### Identity, environment and resource matrix

Each credential-bearing GitHub Environment has its own Microsoft Entra
identity, environment-scoped secret names and least-privilege role assignment
at its own application's existing SWA resource scope. The authoritative
machine-readable matrix is `node scripts/deployment/identities.mjs matrix`.
Public applications intentionally share their existing SWA resource and
resource group across preview, cleanup and production operations; only the
GitHub Environment, federated identity and Azure SWA environment target differ.

| GitHub Environment          | Operation  | Azure identity                          | Existing SWA / resource group                             | Secrets                             | Intended capabilities                                             |
| --------------------------- | ---------- | --------------------------------------- | --------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------- |
| `blog-preview`              | preview    | `blog-preview-deployer`                 | `blog-static-web-app` / `blog-swa-rg`                     | `BLOG_PREVIEW_AZURE_*`              | token read; preview environment read/delete                       |
| `blog-cleanup`              | cleanup    | `blog-cleanup-deployer`                 | `blog-static-web-app` / `blog-swa-rg`                     | `BLOG_CLEANUP_AZURE_*`              | preview environment read/delete only; no token read               |
| `blog-production`           | production | `blog-production-deployer`              | `blog-static-web-app` / `blog-swa-rg`                     | `BLOG_PRODUCTION_AZURE_*`           | token read only; no environment delete or provisioning            |
| `bb-score-preview`          | preview    | `bb-score-preview-deployer`             | `bb-score-static-web-app` / `bb-score-swa-rg`             | `BB_SCORE_PREVIEW_AZURE_*`          | token read; preview environment read/delete                       |
| `bb-score-cleanup`          | cleanup    | `bb-score-cleanup-deployer`             | `bb-score-static-web-app` / `bb-score-swa-rg`             | `BB_SCORE_CLEANUP_AZURE_*`          | preview environment read/delete only; no token read               |
| `bb-score-production`       | production | `bb-score-production-deployer`          | `bb-score-static-web-app` / `bb-score-swa-rg`             | `BB_SCORE_PRODUCTION_AZURE_*`       | token read only; no environment delete or provisioning            |
| `bullet-journal-preview`    | preview    | `bullet-journal-preview-deployer`       | `bullet-journal-static-web-app` / `bullet-journal-swa-rg` | `BULLET_JOURNAL_PREVIEW_AZURE_*`    | token read; preview environment read/delete                       |
| `bullet-journal-cleanup`    | cleanup    | `bullet-journal-cleanup-deployer`       | `bullet-journal-static-web-app` / `bullet-journal-swa-rg` | `BULLET_JOURNAL_CLEANUP_AZURE_*`    | preview environment read/delete only; no token read               |
| `bullet-journal-production` | production | `bullet-journal-production-deployer`    | `bullet-journal-static-web-app` / `bullet-journal-swa-rg` | `BULLET_JOURNAL_PRODUCTION_AZURE_*` | token read only; no environment delete or provisioning            |
| `family-quest-production`   | production | existing isolated Family Quest identity | `family-quest-static-web-app` / `family-quest-swa-rg`     | existing isolated secrets           | unchanged protected production; live PR previews/cleanup disabled |

`*` expands to `CLIENT_ID`, `TENANT_ID` and `SUBSCRIPTION_ID`. The federated
credential subject is
`repo:peterjokumsen/peterjokumsen-nx-workspace:environment:<environment-name>`
with the issuer and audience above. The `blog`, `bb-score` and
`bullet-journal` identities must have no permission on another application's
SWA or resource group and no permission on Family Quest resources. Family Quest
keeps its existing protected `family-quest-production` environment, isolated
credentials, authorization variable and disabled live previews/cleanup;
nothing in this stack authorizes Family Quest staging or preview activation.

### Least-privilege provisioning procedure (owner action)

1. Do **not** create preview SWA resources, preview resource groups or extra
   Bicep templates. The existing application SWA resources and resource groups
   are the deployment targets.
2. Create one Entra ID app registration/service principal per matrix identity
   (no client secrets). Add one federated credential per identity with the
   exact environment subject, issuer and audience above.
3. Create per-resource custom roles (or equivalent least-privilege assignments)
   scoped only to the identity's own application SWA resource:
   - preview: `Microsoft.Web/staticSites/read`,
     `Microsoft.Web/staticSites/listSecrets/action`,
     `Microsoft.Web/staticSites/builds/read`,
     `Microsoft.Web/staticSites/builds/delete` and operation-results read
     required by preview environment reconciliation/deletion;
   - cleanup: `Microsoft.Web/staticSites/read`,
     `Microsoft.Web/staticSites/builds/read`,
     `Microsoft.Web/staticSites/builds/delete` and operation-results read;
     never `listSecrets`;
   - production: `Microsoft.Web/staticSites/read` and
     `Microsoft.Web/staticSites/listSecrets/action`; no environment delete and
     no subscription provisioning permissions.
4. Store each row's three secrets only at its GitHub Environment scope using
   the exact matrix names. Remove legacy repository/org-scoped `AZURE_CLIENT_ID`,
   `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` and `FAMILY_QUEST_AZURE_*`
   secrets after migration so a missing environment secret cannot fall back.
5. Validate with `node scripts/deployment/identities.mjs matrix`,
   `node scripts/deployment/route-deployment.mjs preflight`, and per-environment
   dry-run logins; verify cross-application and Family Quest access is denied.
   Existing valid native preview environments on the existing SWAs must not be
   bulk-deleted as a migration step.

## Reusable project onboarding command

Register and review the new application in `.github/deployment/apps.json` first
(including its existing-design `<app>-static-web-app` / `<app>-swa-rg` mapping,
enabled operations, build/artifact settings and environment mappings). The
owner-run command never edits the registry and refuses unregistered, disabled,
activation-gated or Family Quest applications.

```bash
# Credential-free local plan (default, no Azure/GitHub calls)
pnpm run deployment:setup -- --app my-app

# Explicit read-only live preflight (Azure/GitHub read operations only)
pnpm run deployment:setup -- --app my-app \
  --subscription <subscription-id> \
  --repository peterjokumsen/peterjokumsen-nx-workspace \
  --preflight

# Read-only preflight plus Bicep what-if using the existing .biceps/main.bicep
pnpm run deployment:setup -- --app my-app \
  --subscription <subscription-id> \
  --repository peterjokumsen/peterjokumsen-nx-workspace \
  --what-if

# Execute provisioning/configuration after owner review and risk acknowledgment
pnpm run deployment:setup -- --app my-app \
  --subscription <subscription-id> \
  --repository peterjokumsen/peterjokumsen-nx-workspace \
  --acknowledge-shared-token-risk \
  --apply
```

`--apply` requires explicit `--subscription`, the exact trusted `--repository`
`peterjokumsen/peterjokumsen-nx-workspace` and
`--acknowledge-shared-token-risk`. Live preflight/what-if require explicit
subscription and repository context; `--tenant <id>` may additionally pin the
expected tenant and is validated against the Azure account. Default dry-run is
credential-free and deterministic, printing the resolved Bicep template and
parameters, Free-tier single SWA/resource-group target, native preview policy,
operation-specific GitHub Environments/identities/OIDC federations, RBAC scopes
and actions, secret names (never values), cost guardrails and blocked activation.

The command reuses the canonical registry, `scripts/deployment/identities.mjs`
matrix, environment naming conventions and `.biceps/main.bicep` modules. Apply
performs preflight first, validates existing resources and rules, then executes
only missing operations:

- Creates/reuses one resource group and one Free-tier SWA per application via the
  existing Bicep template; existing compatible resources are reused, not
  recreated. Non-Free SKUs, conflicting locations/staging policies and foreign
  mappings fail closed. Native PR previews are enabled only where registered.
- Creates missing GitHub Environments with automatic cleanup/preview settings and
  a `main` deployment branch policy; production approval remains owner-
  configurable and existing protection rules are preserved. Missing protected
  environments require owner-configured reviewers first.
- Creates/reuses distinct Entra app registrations/service principals per matrix
  identity with exact environment-bound federated credentials (issuer
  `https://token.actions.githubusercontent.com`, audience
  `api://AzureADTokenExchange`, no client passwords).
- Creates/reuses least-privilege custom role definitions/assignments scoped only
  to the app's own SWA resource with operation-specific actions; cleanup never
  receives `listSecrets`, production/cleanup never receive provisioning rights,
  and any broader/cross-resource existing assignment conflicts and fails closed.
- Populates only missing environment-scoped client/tenant/subscription ID secrets;
  existing secret names are reused and never overwritten, and conflicting
  repository-level fallback secrets are rejected. Verification checks names,
  environments, federations, roles, resources and policies; GitHub secret values
  are write-only and cannot be read back, so value equality cannot be verified.
- Never triggers deployment, sets production/Family Quest authorization, creates
  standalone staging resources or deletes old resources/credentials. Partial
  failures stop immediately with a resumable command; rerunning re-observes
  target state and continues only missing operations. Rollback is manual owner
  review/removal of only newly created resources/identities/roles/secrets; do not
  bulk-delete existing previews or credentials.

Owner prerequisites: run with an explicit Azure operator context authorized to
provision the registration's Bicep resources, create/read app registrations and
federated credentials, and assign the scoped custom roles, plus GitHub CLI auth
allowed to manage the repository's environments/secrets. These are separate
operator approvals, not permissions granted to preview/cleanup/production
deployment identities.

### Provider-supported boundary investigation and residual risk

Azure Static Web Apps documents native pull request preview environments on the
same SWA resource (`https://learn.microsoft.com/azure/static-web-apps/preview-environments`)
and resource-level deployment token management
(`https://learn.microsoft.com/azure/static-web-apps/deployment-token-management`).
The deployment token authenticates to the whole Static Web App resource and can
target any environment on that resource; Azure does not expose a
per-environment token or a preview-scoped RBAC permission that restricts a
token-bearing identity to preview deployments only. The only Azure-enforced
boundary is a separate SWA resource, which the owner architecture prohibits for
these public applications. Consequently preview and production are **not** an
Azure-enforced intra-application security boundary: a compromised trusted
workflow or preview credential could deploy to the production environment of
the same app. No provider-supported stricter mechanism preserves this
architecture today.

This residual risk is accepted only after explicit owner acknowledgment before
live cutover. Mitigations that remain mandatory are: separate environment-bound
OIDC identities and environment-scoped credentials for every operation; strict
trusted main-branch workflow/scripts; exact CI artifact/manifest provenance and
operation-specific route bindings; canonical PR/production environment targets
with cleanup restricted to the exact PR number; least-privilege per-resource
RBAC; cross-application and Family Quest isolation; and no repository-level
secret fallback or subscription Contributor grants.

### Production Bicep provisioning privileges

Existing production Bicep (`.biceps/main.bicep`) uses subscription scope to
create the resource group, DNS record, App Insights workspace/component and SWA.
Normal application-only deployments must not require subscription-level
provisioning: the deployment action verifies the existing SWA resource, runs an
app-only token/SWA deploy when infrastructure is unchanged, and fails closed
when infrastructure provisioning is required but not separately authorized.
The action input `provisioning-authorized` defaults to `false` and CD never sets
it to `true`. Separately owner-authorized infrastructure provisioning remains a
distinct privileged operation using `.biceps/main.bicep`; it must use its own
least-privilege provisioning assignment (or time-bound authorized operator
process) rather than granting Subscription Contributor or provisioning rights
to any preview/cleanup/production deployment identity. Provisioning rollback:
after an authorized provisioning run, remove the temporary provisioning grant,
verify normal production deployment works with only resource-scoped
read/listSecrets permissions, and revert Bicep/code changes with the prior
template if needed. Live provisioning itself remains owner-gated and is not
performed by this stack.

## Family Quest authorization gap and staging

`createDeploymentIntents` checks `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED`, but the
current `deploy.yml` does not pass `--authorization`. Family Quest production is
therefore fail-closed regardless of the variable's reported value. The routing
contract keeps that behavior until owner-authorized wiring under #247/#258; it
does not activate live previews, cleanup or a separate staging deployment. A
live Family Quest staging resource is not represented in the current registry.

## Rollback and migration safety

1. Before cutover, keep the existing identities/credentials and native preview
   environment history intact; do not bulk-delete existing valid previews.
2. If OIDC subject migration was performed, restore the prior ref-scoped
   federated credential before reverting environment-scoped credentials, and
   re-verify Azure RBAC least privilege.
3. Revert the CD stack layer commit(s) to the previous workflow revision; the
   registry and environment settings are separate from workflow logic.
4. Keep the preconfigured GitHub Environments and their protection rules in
   place (deleting/recreating environments would lose approval policies).
5. Confirm the previous CD run validates the originating CI manifest and that
   denied/skipped jobs request no approval or secrets.
