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

Before migration, the owner must inspect existing app registrations,
federated credentials and Azure role assignments, add environment-scoped
federated credentials with the exact subjects above plus least-privilege roles,
validate dry-run logins under each environment, and remove obsolete
repository/ref-scoped credentials only after the new path succeeds. Live
cutover requires explicit owner acknowledgment of the resource-wide SWA
deployment-token limitation because no provider-supported per-environment token
or RBAC scope can enforce the intra-application boundary. Production resource
provisioning remains a separately owner-authorized infrastructure operation;
normal application-only deployments must not require subscription-level
provisioning grants.

## Family Quest authorization gap and staging

`createDeploymentIntents` checks `FAMILY_QUEST_DEPLOYMENT_AUTHORIZED`, but the
current `deploy.yml` does not pass `--authorization`. Family Quest production is
therefore fail-closed regardless of the variable's reported value. The routing
contract keeps that behavior until owner-authorized wiring under #247/#258; it
does not activate live previews, cleanup or a separate staging deployment. A
live Family Quest staging resource is not represented in the current registry.

## Rollback

1. Revert the CD stack layer commit(s) to the previous workflow revision;
   registry and environment settings are separate from workflow logic.
2. Keep the preconfigured GitHub Environments and their protection rules in
   place (deleting/recreating environments would lose approval policies).
3. If OIDC subject migration was performed, restore the prior ref-scoped
   federated credential before reverting environment-scoped credentials, and
   re-verify Azure RBAC least privilege.
4. Confirm the previous CD run validates the originating CI manifest and that
   denied/skipped jobs request no approval or secrets.
