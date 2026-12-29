# Azure Static Web Apps deployment notes

## Root cause (issue #274)

Existing app deploy jobs (`blog`, `bb-score`, `bullet-journal`) failed during
`swa deploy` with:

- `Deployment Failure Reason: spawn ETXTBSY`
- `Ultracache download failed (401)`

These failures are transient runner/tooling issues unrelated to application
build output or Family Quest changes. `ETXTBSY` typically occurs when the SWA
CLI binary/cache is executed while still being written (concurrent cache
population on the runner). The Ultracache 401 is a non-blocking cache-download
warning that does not fail the deployment itself.

## Mitigation

- `swa deploy` is wrapped in a 3-attempt retry loop with a 10-second delay
  between attempts in `.github/workflows/deploy.yml`.
- Required check names (`Nx project checks 🧪`, `Repository checks 🔎`) are
  unchanged; the `CD` workflow listens to `CI` completion and consumes its
  versioned affected-project manifest only for successful runs. A valid empty
  manifest skips deployment; PR-close cleanup is triggered independently inside
  CD via `pull_request_target` without requiring CI completion or
  affected-project detection and executes only trusted literal `main` scripts.
- No gates were weakened.

## Retry/idempotent behavior

- Deployments are idempotent: re-running `swa deploy` against the same
  artifact/environment converges to the same state.
- On failure, the job retries up to 3 times before failing.
- Ultracache 401 messages are treated as non-blocking warnings.
- Public applications deploy pull requests to the native SWA preview
  environment (canonical PR number) and main to production on their same
  existing SWA resource and resource group. The action verifies the existing
  resource, and normal app-only deployments never invoke subscription-scope
  Bicep; missing/changed infrastructure fails closed unless separately
  authorized. Preview URLs must resolve to a non-production hostname.
- Preview cleanup runs plan-before-login, revalidates live closed PR state, and
  treats verified missing Azure resources/previews and already-deleted previews
  as idempotent success while failing closed on authorization or provider
  errors. Preview deployments and cleanup for the same app/PR share one
  non-cancelling per-app/per-PR concurrency group to serialize running
  mutations. Delayed deployments revalidate PR state before deploying and
  again after deploying, removing the exact PR preview and failing closed if
  the PR closed during deployment. Previews and cleanup use their own
  environment-bound identities against the same existing app SWA resource;
  because the SWA deployment token is resource-wide, this is not an
  Azure-enforced preview-to-production boundary. Family Quest cleanup remains
  disabled.

## Verification

- `actionlint .github/workflows/deploy.yml` should pass.
