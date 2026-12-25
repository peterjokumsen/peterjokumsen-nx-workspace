# Agent Workflow Index

This directory is the single canonical home for tool-neutral agent playbooks.
`AGENTS.md` is the mandatory repository entry point; these playbooks hold the
detailed procedures for individual lifecycle operations.

## Invocation

- **OpenCode:** use the slash commands listed below. Thin adapters in
  `.opencode/commands/<name>.md` pass `$ARGUMENTS` to the canonical playbook.
- **Other coding agents:** supply the playbook path and arguments as plain
  text, for example:
  `Follow .agents/workflows/plan.md with arguments: #123`.
  Do not assume slash commands work outside OpenCode.
- Read the playbook from disk before acting. Missing or ambiguous arguments
  must be clarified rather than guessed. Read-only operations never authorize
  issue, PR, file or git mutations.

## Lifecycle playbooks

| Playbook                             | OpenCode command              | Default mode                    | Purpose                                                                                                                                                                 |
| ------------------------------------ | ----------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`plan.md`](plan.md)                 | `/plan #issue [--post]`       | Read-only (code and tracker)    | Inspect an issue, dependencies, affected projects and stack needs; produce an ordered plan. Publishing a plan comment requires explicit authorization.                  |
| [`validate.md`](validate.md)         | `/validate [scope]`           | Read-only except explicit fixes | Resolve affected Nx scope, run applicable local checks and report exact commands/outcomes; local checks are not remote merge readiness.                                 |
| [`implement.md`](implement.md)       | `/implement #issue`           | Authorized implementation       | Refresh issue/PR state, plan, implement genuine stack layers, locally validate each layer, converge CI and hand over with issue traceability; never merge.              |
| [`review.md`](review.md)             | `/review #PR\|#issue`         | Read-only by default            | Independently review the current candidate against acceptance criteria/rules, reporting severity with `file:line`, test evidence and missing evidence.                  |
| [`resolve.md`](resolve.md)           | `/resolve #PR\|#issue`        | Authorized remediation          | Fix review/CI findings at the earliest owning layer using existing tooling/`gh` fallback, restack/revalidate exact candidates and respect the three-attempt-per-PR cap. |
| [`housekeeping.md`](housekeeping.md) | `/housekeeping [epic/issues]` | Dry-run read-only; `--apply`    | Reconcile issue/PR state, merged evidence, checklists, blockers and stale handovers; preserve concurrent edits and owner deferrals.                                     |
| [`next.md`](next.md)                 | `/next [--implement]`         | Recommend read-only; opt-in     | Rank eligible unblocked issues, coordinate active work/file overlap and recommend independently executable groups; implement only with `--implement`.                   |

## Supporting workspace workflows

Existing workspace workflows are kept in this tree so agents have one place to
look. They are not lifecycle commands:

- [`build-and-test.md`](build-and-test.md) — affected build, lint and test
  guidance.
- [`create-feature.md`](create-feature.md) — Nx generators for apps, libraries
  and components.
- [`manage-github-actions.md`](manage-github-actions.md) — GitHub Actions
  discovery, conventions and local validation.
- [`blog-management.md`](blog-management.md) — blog content and page workflow.

## Safety defaults

- Workspace has no Nx Cloud configuration; use local Nx cache/execution paths.
- GitHub access may be unavailable or read-only. Report what could not be
  inspected or published instead of guessing or failing with fabricated
  results.
- Never merge PRs, bypass protection or weaken CI checks from a playbook.
- Required checks and CI rules live in `AGENTS.md` and `.github/workflows/`.
- Run `sh .agents/workflows/verify.sh` for read-only contract checks of the
  playbook index, adapters and no-cloud assumption. See
  [`docs/AGENT_PLAYBOOKS.md`](../../docs/AGENT_PLAYBOOKS.md) for portable
  invocation, fallback behavior and verification scenarios.
