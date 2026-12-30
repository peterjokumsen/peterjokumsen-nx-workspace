# Generic Affected-Project E2E & CI Reporting

Any Nx project in this workspace can opt in to CI E2E execution and visual
evidence collection without modifying `.github/workflows/ci-all.yml`.

## How a project opts in

1. Add a `ci-e2e` target to the project's `project.json` (for example,
   running Playwright against the built static app with `CI=true`).
2. Emit evidence under `dist/e2e-evidence/<project>/`:
   - `playwright-results.json` — Playwright JSON reporter output.
   - `screenshots/<app>/<device>/<state>.png` — deterministic named `.png`
     screenshots using synthetic data only (no private family data, IDs or
     credentials). Keep the three path segments (`app/device/state`) because
     `ci-reporting` `v0.4.1` manifests map screenshots and expected coverage by
     that key.
   - `traces/` — optional failure traces/diagnostics.
   - `expected-coverage.json` — optional expected screen/state manifest using
     the `ci-reporting` `v0.4.1` array or `{ "expected": [...] }` shape with
     `platform`, `app`, `device`, `state` (and optional `theme`/`outcome`).

## Central CI execution & artifact contract

- `prepare_affected` discovers affected projects once and filters them by
  `nx show projects --with-target ci-e2e`.
- `e2e_affected` runs only affected opt-in projects in a bounded matrix
  (`max-parallel: 3`, `fail-fast: false`).
- `scripts/ci/e2e-evidence.mjs stage` validates safe paths (no symlinks or
  traversal), inspects `playwright-results.json` and `expected-coverage.json`
  honestly (`present`, `absent`, or `malformed`), and writes
  `evidence-summary.json`.
- Each project uploads `e2e-evidence-<project>` (7-day retention) even on
  failure, without masking the original E2E failure.
- `test_and_lint` (`Nx project checks 🧪`) aggregates `unit_checks` and
  `e2e_affected` so the existing required gate remains authoritative.
- Any project that adds a `ci-e2e` target opts in without editing the central
  workflow; unrelated applications stay opted out. Contract tests exercise both
  the existing `family-quest` project and a synthetic `synthetic-demo` fixture.

## Local commands

```bash
# Run CI E2E for a single opted-in project
pnpm exec nx run <project>:ci-e2e

# Stage and validate its evidence locally
node scripts/ci/e2e-evidence.mjs stage --project <project>

# Run CI contract tests
pnpm run test:ci-contracts
```

## CI reporting (`ci-reporting` `v0.4.1`)

- `.github/workflows/ci-all.yml` emits `ci-report-config` via
  `scripts/ci/report-config.mjs` (even on check failures) using affected
  project metadata. Gate required-job IDs match the actual CI job display names
  (`Repository checks 🔎` and `Nx project checks 🧪`), and LCOV coverage adapters
  are discovered for affected projects with a Jest config (`coverage/<root>/lcov.info`).
- For affected `ci-e2e` projects, `scripts/ci/visual-evidence.mjs` merges each
  project's `screenshots/<app>/<device>/<state>.png` and
  `expected-coverage.json` into the `e2e-visual-evidence` artifact (7-day
  retention). `visual` reporting therefore works for any affected opt-in
  project, not only Family Quest. Missing artifacts or malformed coverage are
  recorded honestly in `visual-evidence-summary.json` rather than fabricated.
- `.github/workflows/ci-report.yml` triggers on `workflow_run: [CI]` and calls
  `peterjokumsen/ci-reporting/.github/workflows/reusable-report.yml@v0.4.1`
  with read-only permissions (`contents: read`, `actions: read`, `checks: read`)
  and 14-day artifact retention (`ci-report-report`, `ci-report-site`). The
  reusable report job does not check out consumer code or run CI again; the
  caller then publishes the assembled site artifact to GitHub Pages only for
  successful trusted same-repository `main` push source runs. PR/failed/
  cancelled source runs never overwrite the published nightly site.
- SonarCloud automatic analysis is configured on the repository as a GitHub
  check rather than a workflow job; the released `ci-reporting` `v0.4.1`
  report schema requires a workflow job for `sonar` evidence, so automatic
  results are not misattributed and remain an independent review signal.
  `scripts/ci/report-config.mjs` supports an opt-in `sonar` section
  (`--sonar-enabled true`) that emits
  `{provider: "sonarcloud", job: "sonar", projectKey}` compatible with the
  pinned `ci-reporting` `v0.4.1` schema. It is disabled by default
  (`SONAR_REPORT_ENABLED` unchanged/unset). `publish_report_config` waits for
  the gated `sonar` job and only enables the section when
  `SONAR_REPORT_ENABLED=true`, `SONAR_CI_ENABLED=true` and the actual `sonar`
  job result is `success`; skipped, failed, fork or stacked-PR runs never
  attribute automatic analysis or missing scanner evidence to the workflow
  job. Owner cutover/rollback and exact-head validation live in
  `docs/sonar-migration.md`.
- Local developer preflight uses the pinned released `ci-reporting v0.7.0`
  standalone CLI via `pnpm sonar:local` (install with
  `pnpm sonar:local:install`); results are advisory only and never replace
  exact-head required checks or SonarCloud results (`docs/sonar-local.md`).
- Cost remains R0: uses standard GitHub Actions artifacts with bounded 7–14 day
  retention and no paid services or Nx Cloud.

### Visual baselines, identifiers and provenance

- Visual baselines are selected by `ci-reporting` from successful trusted
  `main` runs of `ci-all.yml` that contain `e2e-visual-evidence` within the
  last 30 runs. Both nightly (push) reports and PR reports compare against that
  trusted `main` baseline; the current source run is excluded, so a PR never
  supplies its own baseline.
- The first successful `main` capture establishes the baseline automatically:
  no prior artifact reports `awaiting-baseline`/`no-prior-baseline` honestly,
  and the next successful `main` or PR report compares against the retained
  capture. Missing, expired, download-failed, empty and query-failed artifacts
  are reported as unavailable rather than fabricated.
- Screenshot identifiers are stable keys
  `screenshots/<app>/<device>/<state>.png`, mapped to manifest entries by
  `app/device/state`. Encode theme, art style or state variants in `<state>`
  (for example `home-light-rpg` vs `home-dark-pixel`) so a device can capture
  multiple variants without collisions. `scripts/ci/visual-evidence.mjs`
  preserves those identifiers across projects and rejects duplicate screenshot
  identifiers from multiple project artifacts instead of overwriting them.
- Each aggregated `e2e-visual-evidence` artifact records immutable source
  provenance (`sha`, `runId`, `runAttempt`) in `visual-evidence-summary.json`;
  `ci-all.yml` populates it from the exact CI run that captured the images.
  Before aggregation, `visual-evidence.mjs stage` validates each project's
  `evidence-summary.json` project identity, commit SHA, run ID and run attempt;
  missing, malformed or mismatched evidence is reported in `projectEvidence`,
  `provenanceMismatches` and related arrays instead of being copied.
  GitHub Pages publication is serialized and guarded so only the latest
  successful trusted `main` run publishes; out-of-order or delayed runs skip
  publication.
- `ci-reporting` `v0.4.1` records and validates baseline run provenance (run ID,
  commit SHA and attempt) in the report manifest/dashboard. It scopes baseline
  `gh run list` queries to the configured repository, validates the selected run
  attempt and skips corrupt/incompatible baseline artifacts before falling back
  to older successful captures.
- Multi-project baseline selection remains an upstream capability tracked by
  [`peterjokumsen/ci-reporting#118`](https://github.com/peterjokumsen/ci-reporting/issues/118):
  the workspace aggregates all affected opt-in projects into one
  `e2e-visual-evidence` artifact and keeps stable `app/device/state`
  identifiers, but per-project baseline compatibility and independent
  mixed-project selection are not given a consumer-specific workaround.
- A new opt-in project needs no central workflow edit; once its `ci-e2e`
  evidence follows the screenshot/coverage layout above, it participates in
  both per-project Playwright test reporting and aggregated visual comparison.
