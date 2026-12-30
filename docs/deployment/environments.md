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

## Infrastructure environments

Two separate infrastructure environments and OIDC identities are registered in
the canonical registry (`infrastructure.environments`) and identity matrix:

| GitHub Environment   | Operation      | Protection                                         | Identity                      | Secrets                      |
| -------------------- | -------------- | -------------------------------------------------- | ----------------------------- | ---------------------------- |
| `azure-what-if`      | `what-if`      | automatic; trusted-main CI/CD read-only plan only  | `azure-what-if-deployer`      | `AZURE_WHAT_IF_AZURE_*`      |
| `azure-provisioning` | `provisioning` | protected; required reviewer approval on job start | `azure-provisioning-deployer` | `AZURE_PROVISIONING_AZURE_*` |

`azure-what-if` is automatic and read-only: it runs subscription-scope Bicep
what-if with `--validation-level ProviderNoRbac --no-pretty-print` on Azure CLI
`2.76.0` or later and has only management-plane read plus explicit
`Microsoft.Resources/deployments/whatIf/action` and `validate/action`
permissions. It never receives mutation, deployment write, SWA token, RBAC or
Graph/identity-administration permissions.

`azure-provisioning` is manual `workflow_dispatch` only and requires protected
environment approval on the credential-bearing job. Its subscription role has
narrow deployment permissions (`resourceGroups/write` for creation,
`deployments/write`, deployment read/validate/what-if and subscription/resource
group read) and no delete, Contributor, RBAC or identity administration
permissions. Provider write permissions are intentionally separate,
resource-group-scoped roles granted only when explicitly authorized for the
application resource groups and the DNS resource group (for example through
`deployment:setup -- --infrastructure --authorize-provider-permissions`).

Both infrastructure workflows also require the same high-entropy
environment-scoped secret `INFRASTRUCTURE_PLAN_INTEGRITY_KEY` (at least 32
characters; generate with a cryptographically secure random source) in **both**
`azure-what-if` and `azure-provisioning`. It is a shared plan-integrity key, not
an Azure identity credential, and is never committed, printed or placed in
artifacts. Missing or short values fail closed before any Azure login.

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
- `azure-what-if` — automatic; no reviewers or wait timer; custom branch
  policy allowing only `main`.
- `azure-provisioning` — protected with at least one required reviewer and
  **Deployment branches and tags → Selected branches and tags** configured as
  the exact custom pattern `main` only (not `*`, not a release pattern, and not
  the protected-branches option); approvals gate subscription provisioning.
  Keep the environment protected even when no provisioning run is active.
- Add the shared environment-scoped secret `INFRASTRUCTURE_PLAN_INTEGRITY_KEY`
  with the same high-entropy value (at least 32 characters) to both
  `azure-what-if` and `azure-provisioning`.

Do not rely on GitHub implicitly creating an environment when a job first
references it; implicitly created environments have no protection rules. Verify
each environment exists and has the required protection configuration with the
preflight commands:

```bash
# Validate all registered GitHub Environments before CD
node scripts/deployment/route-deployment.mjs preflight

# Strict credential-free validation for manual infrastructure provisioning
GITHUB_TOKEN=<token> node scripts/deployment/route-deployment.mjs preflight-provisioning
```

The commands read the public GitHub Environments API
(`/repos/peterjokumsen/peterjokumsen-nx-workspace/environments`) and fail
closed when:

- a required environment is missing (so CD fails before any credential-bearing
  job can implicitly create an unprotected environment);
- a cleanup environment has required reviewers or a wait timer, because
  cleanup must stay automatic and must not be stranded by an approval policy;
- the protected `family-quest-production` or `azure-provisioning` environment
  has lost its required reviewer protection, or automatic `azure-what-if`
  gained reviewers or a wait timer;
- a custom deployment branch policy excludes `main` for app environments, or
  `preflight-provisioning` finds `azure-provisioning` is not using custom
  branch policies restricted to the exact pattern `main` only (for example
  missing policy, `*`, or additional branch patterns fail closed); or
- the GitHub API returns an error or malformed response (including
  authorization, rate-limit and malformed protection rule failures — these are
  never reported as verified configuration).

`preflight-provisioning` also rejects malformed protection rules, reviewer
entries, environment lists or branch policy payloads. GitHub's environment API
exposes required reviewer entries, wait timer and deployment branch policy, but
does **not** expose the environment/repository "Allow administrators to bypass
configured protection rules" setting (admin bypass) or guarantee reviewer
eligibility/self-review behavior in the response. This preflight does not claim
those settings are enforced by workflow code; owners must verify admin-bypass
and self-review policy manually in Settings → Environments and keep the
required reviewer approval gate active.

Preview, staging and production environments may use default automatic
execution or owner-configured approvals; owner protection changes belong in
Settings > Environments and never require workflow edits. The command also
lists `requiredEnvironments`, `reservedEnvironments` and the OIDC subject
prefix per application. `createDeploymentRoutes` and `createCleanupRoutes` fail
closed if a mapping is missing, unknown or does not match the exact
`<project>-<operation>` allowlist, and denied jobs never resolve an
environment, request approval or access secrets. PR-close cleanup is triggered
by `pull_request_target` closed events, validates same-repository ownership and
live closed PR state, and executes only trusted scripts checked out from literal
`main` (never PR code). Preview deployment and cleanup share a per-app/per-PR
non-cancelling concurrency group to serialize running Azure mutations; the
lifecycle does not depend on GitHub's concurrency queue preserving pending jobs.
`scripts/deployment/preview-lifecycle.mjs` makes explicit typed decisions from
trusted live PR state and deployment provenance:

- Confirmed closed PRs authorize cleanup; cleanup jobs revalidate before
  credentials and again before mutation, and deployment jobs perform the same
  closed-state cleanup if a delayed deployment displaced pending cleanup.
- Open PRs with superseded commits skip deployment/commenting without deleting
  the open preview; reopened PRs refuse stale cleanup and allow a later active
  deployment.
- GitHub outages, malformed state, mismatched bindings and unverified provenance
  fail closed with no destructive action and actionable recovery diagnostics.
- Preview deployments write provenance before Azure mutation and reconcile even
  when the deployment step fails. Confirmed closed PRs trigger idempotent
  cleanup; partial failures on open PRs suppress stale URL comments, preserve
  the preview, and require deployment rerun or later close cleanup.
- Residual races: GitHub live state can change after the final pre-mutation
  recheck; serialized operations ensure an intervening deployment runs after
  deletion, and a future close/deployment rerun recovers deterministic state.
  If reconciliation cannot verify GitHub/Azure state it fails closed without
  deletion; rerun the cleanup or the workflow after the provider recovers.

## Credentials and Azure OIDC

Declare secrets at the **environment scope** only. GitHub reusable workflows
receive only secrets explicitly passed by the caller: each caller job declares
an exact `secrets:` mapping for only its registered environment's secret names
(`<ENVIRONMENT>_AZURE_CLIENT_ID`, `<ENVIRONMENT>_AZURE_TENANT_ID`,
`<ENVIRONMENT>_AZURE_SUBSCRIPTION_ID`, with hyphens converted to underscores)
using `NAME: ${{ secrets.NAME }}`; the reusable workflow declares the same
allowlisted names under `on.workflow_call.secrets` and passes only the
non-secret environment names as inputs. Each credential-bearing job declares
its GitHub Environment, so GitHub resolves the environment-scoped value for
that job while callers never read or forward values. Missing environment
secrets resolve empty and fail closed via `scripts/deployment/credentials.mjs`
before Azure login. Never use `secrets: inherit`, pass secret values through
inputs, or create repository/organization-level secrets named `AZURE_*`,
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

| GitHub Environment          | Operation    | Azure identity                          | Existing SWA / resource group                                         | Secrets                             | Intended capabilities                                                      |
| --------------------------- | ------------ | --------------------------------------- | --------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------- |
| `blog-preview`              | preview      | `blog-preview-deployer`                 | `blog-static-web-app` / `blog-swa-rg`                                 | `BLOG_PREVIEW_AZURE_*`              | token read; preview environment read/delete                                |
| `blog-cleanup`              | cleanup      | `blog-cleanup-deployer`                 | `blog-static-web-app` / `blog-swa-rg`                                 | `BLOG_CLEANUP_AZURE_*`              | preview environment read/delete only; no token read                        |
| `blog-production`           | production   | `blog-production-deployer`              | `blog-static-web-app` / `blog-swa-rg`                                 | `BLOG_PRODUCTION_AZURE_*`           | token read only; no environment delete or provisioning                     |
| `bb-score-preview`          | preview      | `bb-score-preview-deployer`             | `bb-score-static-web-app` / `bb-score-swa-rg`                         | `BB_SCORE_PREVIEW_AZURE_*`          | token read; preview environment read/delete                                |
| `bb-score-cleanup`          | cleanup      | `bb-score-cleanup-deployer`             | `bb-score-static-web-app` / `bb-score-swa-rg`                         | `BB_SCORE_CLEANUP_AZURE_*`          | preview environment read/delete only; no token read                        |
| `bb-score-production`       | production   | `bb-score-production-deployer`          | `bb-score-static-web-app` / `bb-score-swa-rg`                         | `BB_SCORE_PRODUCTION_AZURE_*`       | token read only; no environment delete or provisioning                     |
| `bullet-journal-preview`    | preview      | `bullet-journal-preview-deployer`       | `bullet-journal-static-web-app` / `bullet-journal-swa-rg`             | `BULLET_JOURNAL_PREVIEW_AZURE_*`    | token read; preview environment read/delete                                |
| `bullet-journal-cleanup`    | cleanup      | `bullet-journal-cleanup-deployer`       | `bullet-journal-static-web-app` / `bullet-journal-swa-rg`             | `BULLET_JOURNAL_CLEANUP_AZURE_*`    | preview environment read/delete only; no token read                        |
| `bullet-journal-production` | production   | `bullet-journal-production-deployer`    | `bullet-journal-static-web-app` / `bullet-journal-swa-rg`             | `BULLET_JOURNAL_PRODUCTION_AZURE_*` | token read only; no environment delete or provisioning                     |
| `family-quest-production`   | production   | existing isolated Family Quest identity | `family-quest-static-web-app` / `family-quest-swa-rg`                 | existing isolated secrets           | unchanged protected production; live PR previews/cleanup disabled          |
| `azure-what-if`             | what-if      | `azure-what-if-deployer`                | subscription scope (read-only)                                        | `AZURE_WHAT_IF_AZURE_*`             | read + validated what-if/validate only; no writes/tokens/RBAC              |
| `azure-provisioning`        | provisioning | `azure-provisioning-deployer`           | subscription scope (narrow) + separately authorized RG provider roles | `AZURE_PROVISIONING_AZURE_*`        | approved revalidated deployment; no delete/Contributor/RBAC/identity admin |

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
     `Microsoft.Web/staticSites/builds/delete`;
   - cleanup: `Microsoft.Web/staticSites/read`,
     `Microsoft.Web/staticSites/builds/read`,
     `Microsoft.Web/staticSites/builds/delete`; never `listSecrets`;
   - production: `Microsoft.Web/staticSites/read` and
     `Microsoft.Web/staticSites/listSecrets/action`; no environment delete and
     no subscription provisioning permissions.
4. Create the two infrastructure identities with the same no-client-secret OIDC
   pattern and exact environment subjects above. Assign:
   - `azure-what-if-deployer`: a custom read-only subscription role with the
     `what-if` matrix actions (management-plane reads plus
     `Microsoft.Resources/deployments/whatIf/action` and
     `Microsoft.Resources/deployments/validate/action`), including
     `Microsoft.Web/staticSites/read`, static site config read,
     `Microsoft.OperationalInsights/workspaces/read`,
     `Microsoft.Insights/components/read`, DNS zone/CNAME read and the
     subscription/resource-group/deployment reads. Never grant writes, deletes,
     tokens, RBAC or Graph permissions. Use Azure CLI `2.76.0` or later for
     `ProviderNoRbac`.
   - `azure-provisioning-deployer`: a custom subscription role with only
     subscription/resource-group reads, `resourceGroups/write`,
     `deployments/read`, `deployments/write`, `deployments/operations/read`,
     `deployments/validate/action` and `deployments/whatIf/action`. Do not use
     Contributor or any delete/RBAC/identity permission. Separately create
     scoped provider roles at each application resource group
     (`blog-swa-rg`, `bb-score-swa-rg`, `bullet-journal-swa-rg`, and the same
     pattern for other registered apps as authorized) for static site/config and
     App Insights/Log Analytics writes, and at `peterjokumsen-dns-rg` for DNS
     CNAME read/write. Grant those provider roles only after separate target
     resource-group authorization; provisioning never receives broad provider
     write access at subscription scope.
5. Store each row's three secrets only at its GitHub Environment scope using
   the exact matrix names. Remove legacy repository/org-scoped `AZURE_CLIENT_ID`,
   `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` and `FAMILY_QUEST_AZURE_*`
   secrets after migration so a missing environment secret cannot fall back.
6. Validate with `node scripts/deployment/identities.mjs matrix`,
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

### Infrastructure environment and identity bootstrap (`deployment:setup -- --infrastructure`)

The repository has no standalone `setup-azure-infrastructure.py`; its canonical
equivalent is the existing Node onboarding command with
`--infrastructure`. It reuses the registry, `.biceps/main.bicep`, environment
names and identity matrix rather than duplicating a second infrastructure
matrix:

```bash
# Credential-free local plan for the two infrastructure environments/identities
pnpm run deployment:setup -- --infrastructure

# Read-only live preflight (Azure/GitHub read operations only)
pnpm run deployment:setup -- --infrastructure \
  --subscription <subscription-id> \
  --repository peterjokumsen/peterjokumsen-nx-workspace \
  --preflight

# Explicit apply: environments (with protected reviewer), identities, OIDC
# federations, subscription role and environment-scoped secrets; no app or
# production/Family Quest activation and no Bicep resource provisioning.
pnpm run deployment:setup -- --infrastructure \
  --subscription <subscription-id> \
  --repository peterjokumsen/peterjokumsen-nx-workspace \
  --provisioning-reviewer <github-login> \
  --apply

# Add separately authorized target resource-group provider roles/scopes
pnpm run deployment:setup -- --infrastructure \
  --subscription <subscription-id> \
  --repository peterjokumsen/peterjokumsen-nx-workspace \
  --provisioning-reviewer <github-login> \
  --authorize-provider-permissions \
  --apply
```

The infrastructure mode is credential-free by default, requires explicit
`--subscription` and trusted `--repository` for live modes, requires
`--provisioning-reviewer` when creating a missing protected `azure-provisioning`
environment, and only creates the two infrastructure environments/identities,
their OIDC federations, the narrow subscription role assignments, optional
separately authorized provider RG roles and the six identity environment-scoped
secrets. It never creates application SWAs/resource groups, never activates
production or Family Quest, is idempotent/resumable after partial failures, and
fails closed on conflicting existing roles/identities/environments/secrets. On
reruns it observes existing state and continues only missing operations. The
shared `INFRASTRUCTURE_PLAN_INTEGRITY_KEY` integrity secret is a separate owner
secret that must be added with the same high-entropy value to both
infrastructure environments; the onboarding command does not invent or print
secret values.

Owner prerequisites: run with an explicit Azure operator context authorized to
provision the registration's Bicep resources, create/read app registrations and
federated credentials, and assign the scoped custom roles, plus GitHub CLI auth
allowed to manage the repository's environments/secrets. These are separate
operator approvals, not permissions granted to preview/cleanup/production or
infrastructure deployment identities.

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

### Infrastructure what-if and provisioning workflow

Existing Bicep (`.biceps/main.bicep`) uses subscription scope to create the
application resource group, DNS record, App Insights/Log Analytics and SWA.
Normal application deployments never execute Bicep: the reusable deployment
action resolves and verifies the existing SWA, deploys the packaged artifact
with the environment-scoped token identity, and fails closed with guidance when
the registered SWA is missing. Application preview, cleanup and production
behavior remains app-only and requires no subscription provisioning rights.

Infrastructure changes are handled separately:

- Trusted-main CD calls the reusable `_infrastructure.yml` workflow for
  `what-if` only when CI reports both a successful main push and
  `infrastructure_changed == true`. The what-if job uses `azure-what-if`
  (automatic, read-only), downloads the validated CI manifest, checks Azure CLI
  `>= 2.76.0`, runs `az deployment sub what-if --validation-level ProviderNoRbac`
  and uploads only a redacted `infrastructure-plan` artifact plus summary. It
  runs only for eligible registered applications and excludes Family Quest and
  activation-gated apps; PRs and failed/untrusted CI runs never authenticate.
- Plan classification distinguishes `verified-no-op`, `changed`, `missing`,
  `drifted`, `indeterminate`, destructive deletions and incomplete/unsupported
  analyses. Plans bind the exact trusted commit/base, originating CI run/attempt,
  what-if workflow run/attempt, app, subscription, canonical Bicep parameters,
  template digest and normalized what-if change values. The plan artifact stores
  only a redacted change summary (change type, resource IDs/types/symbolic name
  and property paths) plus an HMAC-SHA256 `changeIntegrity` over deterministically
  canonicalized normalized values (including resource before/after payloads and
  delta entries, preserving value data types and array ordering) and an
  HMAC-SHA256 `planFingerprint` over the binding/provenance/summary/integrity
  evidence. The HMAC key is `INFRASTRUCTURE_PLAN_INTEGRITY_KEY`; raw values,
  unredacted what-if responses, logs and summaries never include before/after
  values or plain guessable hashes of them. Equivalent normalized plans produce
  identical fingerprints; different values at the same property path produce
  different integrity/fingerprint values. Missing/short keys fail closed.
- To provision, an owner dispatches `provision-infrastructure.yml` from `main`
  with `app`, `subscription` and `plan_run_id` (the trusted CD what-if run
  containing the approved artifact). Before the privileged reusable workflow is
  scheduled, a credential-free `preflight` job (no environment, no id-token, no
  secrets) runs `route-deployment.mjs preflight-provisioning` using
  `GITHUB_TOKEN` to verify `azure-provisioning` exists, has required reviewers
  and custom branch policies allowing only exact `main`, and fails closed on
  missing/malformed/inaccessible/weakened configuration. The reusable workflow's
  credential-bearing provisioning job declares the protected
  `azure-provisioning` environment, so required reviewers approve before any
  secret is read or Azure login occurs. After approval it rechecks the plan
  binding, revalidates the provisioning environment protection, skips verified
  no-op plans without login, and rejects stale, unauthorized, destructive,
  drifted, incomplete or differently fingerprinted plans. Before Azure
  authentication it verifies the integrity key and environment-scoped
  credentials, matches the explicit subscription to the environment secret,
  checks the supported Azure CLI version, then logs in, runs a fresh `Provider`
  what-if, compares its keyed fingerprint/integrity to the approved plan,
  deploys with `az deployment sub create` (subscription-scope deployments are
  incremental by ARM semantics and have no `--mode` option), and verifies the
  Free-tier SWA target. No delete, Contributor, RBAC or identity-admin
  permission is granted to the provisioning identity.

Owner prerequisites remain: configure `azure-what-if` and `azure-provisioning`
environments, exact environment-scoped identity secrets and the same
high-entropy `INFRASTRUCTURE_PLAN_INTEGRITY_KEY` in both environments; create
the two OIDC identities and least-privilege roles (including explicitly
authorized resource-group provider roles); configure `azure-provisioning`
required reviewers and custom exact-`main` branch policy; run
`route-deployment.mjs preflight-provisioning`; confirm Azure CLI `>= 2.76.0`;
and approve provisioning runs in the protected environment. Live provisioning is
not run by CI; it occurs only after owner approval. Rollback: revert the
Bicep/code change and dispatch a fresh what-if/provisioning run for the prior
commit, or remove only the provisioning run's newly created resources after
owner review; revoke the provider roles/identity credentials if unintended
provisioning is suspected, then re-verify app-only deployment still works with
only resource-scoped read/listSecrets permissions. Rotating the integrity key
invalidates existing plan artifacts; generate a fresh trusted-main what-if plan
after updating the shared secret in both environments.

### Azure what-if analysis limitations

Azure what-if is a preview, not a deployment guarantee (see Microsoft docs:
<https://learn.microsoft.com/azure/azure-resource-manager/bicep/deploy-what-if>):

- What-if output can include expected noise/false positives (for example
  read-only/defaulted properties reported as changed or deleted).
- What-if cannot evaluate `reference()`, `list*()` calls, secure parameter
  values, non-deterministic functions (`utcNow()`, `newGuid()`) or resources
  deployed outside the same template; such properties may appear unresolved or
  as predicted changes.
- Nested-template expansion limits are 500 nested templates, 800 cross-resource
  group resources and five minutes; exceeding them marks remaining changes
  `Ignore`, which this workflow treats as incomplete and rejects. Short-circuited
  resources emit diagnostics and are also rejected as incomplete/indeterminate.
- `ProviderNoRbac` validates template/provider preflight with read access only
  and does not prove the provisioning identity can write; the provisioning flow
  reruns a fresh `Provider` what-if with the deployment identity before applying.
- An unchanged or empty what-if result is not by itself proof that deployment is
  safe; trusted-code bindings, exact plan review/approval, keyed value
  fingerprints, destructive-change rejection and post-provision verification
  remain required.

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

## Related deployment runbooks

- [pull-request-target-review.md](pull-request-target-review.md) — security
  review and scoped repository Actions policy exception for PR-close cleanup.
- [owner-remediation.md](owner-remediation.md) — owner-approved, idempotent
  commands for Actions policy, Azure RBAC reconciliation, provisioning approval
  and integrity-key verification, plus gated legacy credential removal.
- [live-acceptance.md](live-acceptance.md) — controlled live acceptance test
  for affected-only deployment, native SWA previews, PR-close cleanup and
  unaffected/Family Quest guardrails.
