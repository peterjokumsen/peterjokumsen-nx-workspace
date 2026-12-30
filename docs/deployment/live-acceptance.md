# Controlled live CD acceptance test

## Scope and authorization

This test verifies live affected-only deployment, native Azure Static Web Apps
preview creation, PR-close cleanup and unaffected-project behavior on the
existing Free-tier resources. It does not authorize infrastructure
provisioning, paid resources, Family Quest activation, automatic merging or
legacy credential removal. The owner must explicitly authorize each live step.

Preconditions:

- Latest `origin/main` includes the static project job-name fix (`#364`) and
  has green required CI, SonarCloud and post-merge CD startup.
- The narrow repository Actions policy for `.github/workflows/deploy.yml`
  described in [pull-request-target-review.md](pull-request-target-review.md)
  is applied and verified; without it `pull_request_target` cleanup cannot
  start.
- Azure RBAC reconciliation from [owner-remediation.md](owner-remediation.md)
  is applied and re-verified with `route-deployment.mjs preflight` and
  `preflight-provisioning`; `azure-provisioning` approval reviewer and exact
  `main` branch policy remain enforced.
- The shared `INFRASTRUCTURE_PLAN_INTEGRITY_KEY` existence/equality check is
  complete without printing or rotating the value. Legacy repository-level
  credentials stay in place until this test passes and the owner explicitly
  authorizes their removal.
- Family Quest remains protected, isolated and live-disabled; do not set or
  pass authorization, and do not enable Family Quest preview/cleanup/staging.
- Use same-repository branches only (never forks). Keep test commits small and
  reversible; do not add paid resources, new SWAs, DNS changes or Bicep
  changes.

Record a baseline before starting:

```bash
gh run list --repo peterjokumsen/peterjokumsen-nx-workspace --limit 10
gh api repos/peterjokumsen/peterjokumsen-nx-workspace/deployments --paginate
az staticwebapp environment list --name blog-static-web-app \
  --resource-group blog-swa-rg --query '[].{name:name,status:status}'
az staticwebapp environment list --name bb-score-static-web-app \
  --resource-group bb-score-swa-rg --query '[].{name:name,status:status}'
az staticwebapp environment list --name bullet-journal-static-web-app \
  --resource-group bullet-journal-swa-rg --query '[].{name:name,status:status}'
```

## Acceptance cases

### 1. Unaffected and valid-empty behavior

1. Open a same-repository PR changing only `ci-contracts` or documentation so
   the CI manifest has `deployableProjects: []` (an unaffected-only change).
2. Verify CI success and CD `workflow_run` completion with all project
   staging/cleanup/production jobs skipped before runner allocation; no
   environment approval or Azure login for app jobs.
3. Verify no deployment record or SWA preview environment was created.
4. Close the PR without merging in a separate step if cleanup on an absent
   preview is being exercised; cleanup must either skip for disabled config or
   return idempotent verified-absent success for public apps with no preview.

### 2. Affected public-app preview

1. Open a same-repository PR changing one public app only (for example a safe
   visible text change in `blog`). Keep `family-quest` untouched.
2. Verify CI publishes a manifest whose `deployableProjects` includes only the
   affected app.
3. Verify CD preview job runs only for that app under its `<app>-preview`
   GitHub Environment; other public app previews and production jobs skip;
   Family Quest preview/cleanup/production skip; no Bicep/infrastructure job
   runs.
4. Verify the native Azure SWA preview exists on the same existing SWA with
   environment name equal to the PR number, status `Ready`, and hostname is
   not the production/default hostname. The app is deployed only to that
   preview; production hostname/resource group/SKU are unchanged.
5. Verify the sticky preview comment URL matches the non-production preview
   hostname and readiness succeeded. Record the workflow run/job names and
   route summary (expected static names `Blog / Staging / PR deployment`,
   etc.) without copying credentials.

### 3. PR-close cleanup and isolation

1. After the preview is confirmed active, close the affected PR unmerged or
   merge according to the authorized test path. Verify `CD` cleanup runs
   through `pull_request_target` for the affected app only, with no CI
   dependency and no deployment/production route.
2. Verify the exact PR-number preview is deleted from the existing SWA and
   cleanup reports success. Verify production/default environment, other
   existing previews (for example preview `225` if still present), other
   apps' SWAs and resource groups are unchanged.
3. Close a PR for an unaffected public app with no preview and verify
   idempotent absent success; re-running cleanup for an absent preview must
   also succeed without Azure delete errors.
4. Confirm Family Quest cleanup is skipped and no Family Quest credential,
   environment, authorization variable or resource is touched.
5. Confirm cleanup never deletes the SWA/resource group/production environment
   and that a fork close remains rejected before credential access.

### 4. Affected production deployment (owner-approved merge only)

1. After preview and cleanup acceptance passes, owner explicitly authorizes
   merging the controlled public-app change to `main`.
2. Verify push CI success and CD production job runs only for the affected
   app under `<app>-production`; unaffected apps and Family Quest production
   skip. No preview or cleanup job runs for the push.
3. Verify the app-only deployment verifies the existing Free-tier SWA, emits
   a successful deployment record, and does not run subscription Bicep or
   change infrastructure. Confirm production site readiness and a reversible
   revert path documented before merge.
4. Revert or complete the controlled production change according to owner
   decision; do not bulk-delete previews or resources.

### 5. Family Quest guardrail

Verify regardless of test changes that Family Quest preview/cleanup remain
disabled, production remains protected/fail-closed unless separately
authorized under #247/#258, and no Family Quest live activation occurs. Do not
use this test to change its authorization.

## Final evidence and exit criteria

Attach to #353/#354/#282 (redacted, no secrets):

- CI/Sonar/CD run links and conclusion; verified static project-grouped job
  names.
- Manifest `deployableProjects` and route summary for each case.
- GitHub deployment records and environment names.
- Azure `staticwebapp environment list` before/after showing exact preview
  creation/deletion and unchanged production/other previews.
- Cleanup idempotency/provider-error behavior and Family Quest/other-app skip
  evidence.

Only after all authorized cases pass may the owner separately authorize
legacy credential removal. Infrastructure provisioning remains independently
protected and is not part of this acceptance test.
