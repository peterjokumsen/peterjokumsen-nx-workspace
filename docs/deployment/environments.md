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

Declare secrets and variables at the **environment scope** only; workflows use
explicit secret passing and never `secrets: inherit` or repository-level
fallback. Shared applications use `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and
`AZURE_SUBSCRIPTION_ID`; Family Quest uses its isolated
`FAMILY_QUEST_AZURE_*` secrets scoped solely to `family-quest-production`.
Never grant preview or cleanup identities access to production resources.

Adding a GitHub Environment to a job changes the Azure federated credential
subject claim from `repo:peterjokumsen/peterjokumsen-nx-workspace:ref:refs/heads/main`
to:

```text
repo:peterjokumsen/peterjokumsen-nx-workspace:environment:<environment-name>
```

Issuer: `https://token.actions.githubusercontent.com`
Audience: `api://AzureADTokenExchange`

Before migration, the owner must:

1. Inspect the existing App Registration federated credentials and their Azure
   RBAC role assignments per resource group.
2. Add environment-scoped federated credentials with the exact subject above
   and least-privilege roles (preview/cleanup identities scoped to preview
   resources only).
3. Validate the new OIDC subject, audience and branch/environment restrictions
   with a dry-run login under each environment, then remove obsolete
   repository/ref-scoped credentials only after migration succeeds.
4. Keep environment-scoped secrets isolated per credential profile.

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
