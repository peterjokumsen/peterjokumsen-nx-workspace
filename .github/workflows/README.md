# Workflows

This folder contains workflows run in GitHub. This readme created as a way to document the workflow(s) and re-usable workflows. **But...** on creation of this I've realized that it creates more maintenance that I could end up forgetting to do in the future.

So I think the approach will be to have comments in each workflow to describe it's purpose so that when that changes it can be updated at the same time, hopefully.

And this file will be a broad summary of what the thinking is for this folder without touching on specifics that will change.

## Naming conventions

### Re-usable workflows

Starts with `_` to place the file at the top.

Followed by `workflow` to highlight that it is a re-usable workflow.

Then `.jobs.` to highlight that the workflow contains jobs, technically not needed.

The the purpose of the workflow, with `_` in place of space.

### Actual workflows

Use stable workflow names without trigger-pattern punctuation: `CI` and `CD`.
CD listens to completion of CI and selects eligible applications only after
validating the originating successful CI manifest. CI publishes the manifest
even when no application build is needed; failed or cancelled required jobs
never authorize deployment. PR-close cleanup is triggered independently inside
CD via `pull_request_target` and never depends on CI completion or affected
detection. Cleanup validates same-repository ownership and live closed PR state,
checks out only literal `main` with credentials disabled, and never executes PR
code. Preview deployment and cleanup share non-cancelling per-app/per-PR
concurrency to serialize running mutations; typed lifecycle decisions
(`scripts/deployment/preview-lifecycle.mjs`) use trusted live PR state and
deployment provenance, reconcile after deployment including failed steps, and
fail closed without deletion on unknown/outage state.

CD calls one reusable project group per registry application with static job
names (Blog, Baseball Score, Bullet Journal, Family Quest). Each project group
exposes three conditional jobs — Staging / PR deployment, PR cleanup and
Production deployment — declared inside `_deploy-project.yml`. Denied or
unaffected operations skip before runner allocation, environment approval or
credential access. Project bindings carry exact CI run/attempt and separate PR
head versus artifact SHAs; only validated routing authorizes a job.

Infrastructure changes are isolated from app deployments. Trusted-main CD calls
the reusable `_infrastructure.yml` workflow for a read-only `azure-what-if`
plan only when the CI manifest reports eligible changed infrastructure; it
uploads a redacted plan artifact and summary (no-op, changed, missing, drifted,
indeterminate, destructive/incomplete). Normal `_deploy-project.yml` app jobs
never execute Bicep and verify the existing SWA before app-only deployment.
Provisioning is manual via `provision-infrastructure.yml` (`workflow_dispatch`
on `main` with `app`, `subscription` and `plan_run_id`); a credential-free
preflight job first verifies the protected `azure-provisioning` environment has
required reviewers and a custom branch policy allowing only exact `main`, then
the credential-bearing job uses that protected environment, requires reviewer
approval, rechecks environment protection and plan binding (keyed HMAC over
normalized what-if values with the shared `INFRASTRUCTURE_PLAN_INTEGRITY_KEY`
environment secret), skips verified no-ops, and revalidates a fresh Provider
what-if before subscription-level incremental deployment (`az deployment sub
create` has no `--mode` option). Both infrastructure identities remain
least-privilege and environment-scoped.

CD's routing contract (`scripts/deployment/route-deployment.mjs`) maps each
registered application and operation to an explicit allowlisted GitHub
Environment (`<project>-preview`, `<project>-production`, `<project>-cleanup`,
and `<project>-staging` only where authorized) and to the application's one
existing Azure Static Web App and resource group. Preview and cleanup target the
native pull-request environment on that same resource while production targets
its production environment. Denied or unaffected routes never carry an
environment, resource target, runner, approval or credential. See
[docs/deployment/environments.md](../../docs/deployment/environments.md) for
owner preconfiguration, OIDC subject changes, residual token-scope risk,
reusable `pnpm run deployment:setup -- --app <app>` onboarding (credential-free
dry-run; explicit `--apply` for approved provisioning) and rollback.

Badge links use workflow file paths, and descriptive job names remain
unchanged for required checks. GitHub Actions runner dependencies support
Node.js 24; retain existing coverage thresholds and publishing configuration.
