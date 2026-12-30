# SonarCloud automatic-to-CI analysis migration

Status: **prepared, not activated**. Automatic analysis remains enabled and the
CI scanner job is disabled by default. No SonarCloud setting, plan, ruleset,
credential or repository variable was changed by this implementation. The
owner must approve and perform the coordinated cutover below.

## Current baseline (verified read-only on 2026-12-31)

- SonarCloud project `peterjokumsen_peterjokumsen-nx-workspace` in organization
  `peterjokumsen`, visibility `public`, `autoscanEnabled: true`,
  `ciName: Autoscan`.
- Organization subscription is `FREE`. FREE includes main-branch analysis and
  pull-request analysis only when the pull request targets `main`; it does not
  include arbitrary branch analysis or stacked PRs based on non-main branches.
  Local isolated branch submission is therefore expected to return `blocked`
  (`plan-isolation-unavailable`); use IDE Connected Mode as the local fallback.
- Quality gate: `No actionable issues` (key `169132`), not the default gate.
- Quality profiles: `Sonar way comprehensive` for CSS, JS, JSON, shell, TS, web
  (HTML) and YAML.
- New-code default: 30-day period (organization default).
- Existing required checks: `Repository checks 🔎` and `Nx project checks 🧪`.
  SonarCloud automatic analysis is currently a GitHub check, not a workflow job
  and not a required ruleset check. `ci-reporting` workspace pin is `v0.4.1`
  and `SONAR_REPORT_ENABLED` is unset, so report config omits the `sonar`
  adapter and automatic results are never attributed to a workflow job. The
  pinned `v0.4.1` report config schema supports the optional
  `{provider: "sonarcloud", job, projectKey}` section when explicitly enabled
  after cutover.
- Local developer tooling is the pinned released standalone CLI
  `ci-reporting v0.7.0` behind `pnpm sonar:local` (install once with
  `pnpm sonar:local:install`; see [`sonar-local.md`](sonar-local.md)). Its
  default preflight is offline and advisory, capability is `not-evaluated`,
  and it is never used for official PR/main analyses.

## Prepared CI scanner contract

`.github/workflows/ci-all.yml` includes a `sonar` job that is **skipped unless
the repository variable `SONAR_CI_ENABLED` is exactly `true`**. The variable
does not exist today.

When explicitly enabled after cutover, the job:

- Runs only on pushes to `main` and trusted same-repository pull requests whose
  base branch is `main`. Fork pull requests are skipped before runner
  allocation/credentials. Stacked pull requests targeting a non-main parent
  branch are explicitly deferred until retargeted to `main`; the actual GitHub
  base is never rewritten to fake a supported target.
- Uses `needs: prepare_affected` for the exact `head_sha`/`base_sha` already
  computed by CI, checks out that exact head commit with full history, and
  never analyzes a dirty or synthetic candidate.
- Requests only `contents: read` and `id-token: write`; it uses supported
  secretless OIDC authentication (`SonarSource/sonarqube-auth-action@v1.2.0`,
  pinned to commit `b372e2c2930aadfcc4f4399446da1e12772709ad`) and never
  references `secrets.SONAR_TOKEN` or `secrets.*`.
- Reuses the canonical `pnpm run sonar:coverage` full-scope preparation and
  `sonar-local.json`/`sonar-project.properties` report scope.
- Runs `scripts/sonar/ci-preflight.mjs` after authentication and **before**
  scanner upload. It validates the organization plan (FREE allowed for main
  and main-targeted PRs; OSS requires public visibility; unknown/unsupported
  plans blocked), project identity/qualifier/visibility and explicit CI-based
  analysis mode (`sonar.autoscan.enabled=false`). Automatic or unknown
  analysis mode, forks, stacked PR bases and unsupported plans fail closed
  before upload and write `preflight.json`; it never changes provider settings.
- Runs the scan action (`SonarSource/sonarqube-scan-action@v9.0.0`, commit
  `df8fcbf68e4d0aa897a60b23717c13dec6bfe079`) pinned to scanner `8.5.0.16571`,
  matching `config/sonar-scanner.json`, with explicit
  `-Dsonar.scm.revision=<exact head SHA>` and scanner metadata path.
- Runs `scripts/sonar/ci-evidence.mjs` after the scan:
  - polls the exact CE task ID from scanner metadata through `/api/ce/task`
    with `additionalFields=scannerContext`, validates project/component and
    terminal `SUCCESS` with an analysis ID;
  - for pushes verifies the latest branch-scoped
    `/api/project_analyses/search` entry matches the exact analysis ID and
    candidate revision;
  - for pull requests **never** calls the branch-only analyses API with a
    `pullRequest` parameter. It verifies the CE task `pullRequest` equals the
    PR number, the scanner context `sonar.scm.revision` equals the candidate
    SHA, and the supported `/api/project_pull_requests/list` entry reports the
    exact candidate commit and target branch. Missing/conflicting revision or
    PR evidence is reported as unavailable rather than fabricated;
  - resolves the quality gate by exact `analysisId` and fails on non-passing
    or unknown status;
  - retrieves all paginated target-scoped (`branch` for main pushes,
    `pullRequest` for PRs) findings and **revalidates** exact task/analysis,
    candidate provenance and latest PR/branch analysis after paginated
    retrieval; a concurrent PR update or newer branch analysis fails closed
    with no findings or pass claimed;
  - uploads `sonar-ci-evidence` JSON (`preflight.json`, `evidence.json`) with
    7-day retention.
- Does not change required-check identities, `publish_manifest`, CD/cleanup,
  E2E selection, reporting workflows, deployment workflows, or the R0 cost
  model. The job adds GitHub-hosted CI time only after activation.

## Owner prerequisites and approval gates

Before any live activation, the owner must:

1. Confirm the current SonarCloud plan and project configuration support
   CI-based scanner analysis for main pushes and main-targeted PRs while
   automatic analysis is disabled, and confirm R0 cost remains unchanged (no
   paid plan, extra secret, or new service). On FREE, stacked PR analysis is
   deferred; use main-targeted PRs after retargeting or owner-approved
   cumulative-to-main strategy if documented and supported.
2. Record the pre-change baseline in the cutover record:
   - automatic analysis enabled (`Autoscan`), last successful main/PR check;
   - quality gate `No actionable issues` (`169132`) and its conditions;
   - active quality profiles for JS/TS/CSS/web/JSON/YAML/shell;
   - new-code period (30 days);
   - required GitHub checks/rulesets (`Repository checks 🔎`,
     `Nx project checks 🧪`) and any existing Sonar check.
3. Confirm the repository is bound to the project through the SonarCloud GitHub
   integration and an organization administrator has enabled **Secretless
   analysis for GitHub Actions** (OIDC). Confirm no IP allow-list blocks
   GitHub-hosted runner OIDC exchange. If secretless auth cannot be enabled,
   stop and request explicit owner approval for an alternative; do not add
   stored secrets or extract CI credentials.
4. Decide the check rollout separately: the prepared `sonar` job is not added
   to the required ruleset. Making it required or changing branch protection is
   an explicit owner action after evidence is proven.
5. If truthful `ci-reporting` Sonar evidence is desired, plan the opt-in
   report enablement separately. The pinned `v0.4.1` schema supports the
   optional `sonar` section, but it must only be enabled when the actual
   scanner job ran and produced evidence (`SONAR_REPORT_ENABLED=true` together
   with `SONAR_CI_ENABLED=true` and a successful `sonar` job); automatic
   analysis results are never attributed to the workflow job.

## Coordinated cutover checklist

Perform only after explicit owner approval, in this order:

1. Merge the prepared stack layers through the normal review/merge process;
   verify the repository variable `SONAR_CI_ENABLED` is absent so CI still
   skips the scanner job and automatic analysis remains functional.
2. Capture the baseline evidence above and record the exact candidate SHA of
   the last healthy `main` run.
3. In SonarCloud, disable **automatic analysis** only at the authorized
   cutover moment (Administration > General Settings > Analysis method for this
   project). Do not change quality gate, profiles, exclusions or plan.
4. Create the repository variable `SONAR_CI_ENABLED=true`. Do not create a
   `SONAR_TOKEN` secret for the default secretless workflow.
5. Trigger/observe a trusted `main` push CI run and verify:
   - the `sonar` job runs (not skipped), `Repository checks 🔎` and
     `Nx project checks 🧪` remain successful with unchanged identities;
   - `preflight.json` reports eligible FREE/main capability and CI-based mode;
   - `evidence.json` reports `status: passed`, exact task/analysis IDs,
     matching `headSha`, branch attribution and quality gate `OK`;
   - SonarCloud `main` analysis advances to the exact `headSha` and the
     dashboard/gate update;
   - no automatic-analysis check is duplicated.
6. Open/refresh a representative same-repository PR targeting `main` and
   verify:
   - the `sonar` job runs and evidence records exact head/base refs and PR
     number;
   - PR attribution comes from CE task `pullRequest`, scanner-context revision
     and the supported PR list commit SHA (never branch-only analyses with a
     fake `pullRequest` parameter);
   - existing affected-only CI/E2E/manifest/deployment behavior is unchanged.
     Stacked PRs based on non-main branches are expected to skip the scanner job;
     verify they still run affected-only CI and report the deferred capability
     honestly.
7. Only after the main + main-targeted PR smoke checks pass should the owner
   consider making any Sonar check required, upgrading the `ci-reporting` pin
   if needed, and then setting `SONAR_REPORT_ENABLED=true` (default/unset is
   `false`). The workflow emits the `sonar` report config only when
   `SONAR_REPORT_ENABLED=true`, `SONAR_CI_ENABLED=true` and the `sonar` job
   succeeded, and `ci-reporting` still checks the source job status/evidence.
   Record the final evidence and approvals.
8. Re-verify exact-head required CI checks (`Repository checks 🔎`,
   `Nx project checks 🧪`) and exact-head SonarCloud results after every push;
   advisory local preflight or stale/stacked evidence never substitutes for
   exact-head validation.

## Rollback procedure

If verification fails, evidence is missing/stale, checks regress, or behavior
is unexpected:

1. Remove or set `SONAR_CI_ENABLED` to `false` and remove/set
   `SONAR_REPORT_ENABLED` to `false` (owner actions) so the `sonar` job skips
   and reporting omits Sonar workflow evidence on subsequent runs. Do not leave
   a failing scanner job racing automatic analysis.
2. Restore the previous SonarCloud configuration by re-enabling **automatic
   analysis** for the project (the pre-change baseline). Confirm the existing
   automatic-analysis GitHub check returns on the next push/PR.
3. Record the failed run ID/attempt, exact head/base SHA, artifact
   `sonar-ci-evidence` diagnostics and Sonar task/analysis IDs in the issue/PR
   handover. Do not delete analyses/branches or change project settings beyond
   restoring automatic analysis.
4. If rollback requires changing any setting, credential or ruleset, stop and
   request owner action; agents must not mutate SonarCloud/GitHub settings,
   secrets, rulesets or production data.
5. Optionally revert the gated workflow/pipeline PR through normal review after
   automatic analysis is confirmed healthy. Keep tracked `sonar-project.properties`,
   `sonar-local.json`, `config/sonar-scanner.json`, coverage preparation and the
   pinned local wrapper as offline developer tooling unless the owner chooses
   to remove them.

## Remaining owner actions and blockers

- Owner approval and live cutover have **not** been performed; automatic
  analysis remains active and `SONAR_CI_ENABLED` is unset.
- Current organization plan is `FREE`, so isolated local submission is blocked
  (`plan-isolation-unavailable`) and IDE Connected Mode is the fallback; FREE
  CI analysis is limited to main and main-targeted PRs, with stacked PR bases
  explicitly deferred.
- Secretless GitHub Actions auth must be enabled by a SonarCloud organization
  administrator; no live scan authentication or token was requested or used.
- Ruleset/required-check changes and any `ci-reporting` Sonar evidence
  activation remain separate explicit owner decisions.
