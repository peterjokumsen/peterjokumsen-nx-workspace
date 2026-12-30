# Security review: `pull_request_target` for PR-close cleanup

## Purpose

`CD` (`deploy.yml`) listens to `pull_request_target: closed` so preview cleanup
runs after a same-repository pull request closes without depending on CI
completion or an affected-project manifest. Cleanup requires environment-scoped
OIDC credentials and Azure RBAC, so it cannot use `pull_request` safely: that
event runs a workflow from the pull-request merge/head revision where a
contributor could alter workflow commands or Actions with secret access.

GitHub blocks `pull_request_target` on public repositories by default. This
review documents why a narrow repository Actions policy exception for
`.github/workflows/deploy.yml` is acceptable, and the invariants that must stay
intact while the exception is enabled.

## Existing security controls

- The workflow definition and every executed script are checked out from
  literal `main` with `persist-credentials: false`; no pull-request head,
  merge revision, fork repository, downloaded artifact or PR-controlled script
  is checked out or executed in cleanup.
- The event is limited to `types: [closed]` on `branches: [main]`.
- `prepare_deployment` requires `pull_request_target`, `refs/heads/main`,
  `github.workflow_ref` at `main`, `action == closed`, closed PR state,
  `base.ref == main`, and same-repository head/base ownership before routing.
- Cleanup route validation re-fetches live PR state from GitHub and requires a
  closed PR matching the exact canonical positive PR number, targeting `main`,
  with trusted repository ownership. Fork PRs and reopened PRs are rejected.
- The cleanup job requires the exact periodically checked-out `main` scripts,
  an explicit allowlisted cleanup GitHub Environment, and an environment-scoped
  OIDC identity. The cleanup identity has no `listSecrets` permission.
- The route binding must target the app's registered existing SWA resource,
  the exact `<app>-cleanup` environment and the exact PR-number preview
  environment; production/native-default/other-PR/other-app targets fail
  closed.
- Preview lifecycle planning happens before Azure login; deletion revalidates
  the route and live state immediately before mutation. Verified missing
  resources/previews are idempotent success; auth/provider failures fail
  closed. Family Quest cleanup is disabled and its previews are never touched.
- Job permissions are least privilege (`contents: read`, `id-token: write`,
  `pull-requests: read` in the cleanup job; no write token or `secrets:
inherit`), and Actions are SHA-pinned.
- Job concurrency per app/PR is non-cancelling and shared with preview
  deployment to serialize Azure mutations; pre-deploy and pre-delete state are
  rechecked rather than relying on GitHub queue ordering.

## Conditions for the policy exception

The owner may enable a repository Actions policy only with all of these
restrictions:

- Scope the policy to `.github/workflows/deploy.yml` only (`workflow_path`
  include exact file; do not use `~ALL` or organization-wide allowance).
- Allow only the events required by that file:
  `workflow_run` and `pull_request_target`.
- Keep enforcement `active`; do not add actor allowances or weaken branch
  protection/review rules.
- Re-review any future `.github/workflows/deploy.yml` change that adds new
  event types, checkouts, scripts, artifacts or credentials to the cleanup
  path. Keep the repository branch ruleset requiring review.

No workflow code change is required for this policy. Do not replace cleanup
with `pull_request` plus secrets, and do not enable an unrestricted
`pull_request_target` policy for other workflows.

## Verification after policy application

1. `GET /repos/peterjokumsen/peterjokumsen-nx-workspace/actions/policies`
   returns exactly the scoped policy for `deploy.yml` with allowed events
   `workflow_run` and `pull_request_target`.
2. A same-repository PR close starts `CD` with the cleanup route selected,
   while fork closes remain unauthorized/denied before credentials.
3. No preview deletion targets production, another PR, another app or the
   SWA/resource group itself. Missing previews return idempotent success.
4. Re-run the security-focused workflow contract and cleanup lifecycle tests
   after any change to the workflow.

Exact owner commands are in
[owner-remediation.md](owner-remediation.md).
