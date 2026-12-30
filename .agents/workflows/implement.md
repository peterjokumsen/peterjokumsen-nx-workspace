---
name: implement
description: Implement a GitHub issue end to end with issue traceability, genuine stack layers, local validation and bounded CI convergence; never merge.
argument-hint: '#issue'
---

# Implement Playbook

Implement the scoped work for one GitHub issue or documented stack layer,
keeping the issue and PRs traceable and stopping before human review/merge.

## Inputs

- Required: one issue reference (`#123`, `123` or a full issue URL).
- Missing, closed-as-completed, superseded or ambiguous issue references: stop
  and ask or report the conflict. Do not guess a different issue.

Invoking `/implement` authorizes scoped code/file changes, issue/PR comments,
branch/commit/push and PR creation/updates for that issue. It does **not**
authorize merging, bypassing protection, deploys, changing required gates or
creating new services/credentials/workflow automation.

## Rules

- Follow `AGENTS.md` and the relevant playbooks (`plan`, `validate`, `resolve`)
  instead of duplicating their policy.
- Refresh GitHub state before acting. If GitHub is unavailable or read-only,
  continue only with safe local work and record pending issue/PR actions in
  the handover; never fabricate published results.
- Work only within the issue's documented scope. If you discover out-of-scope
  work, search for an existing issue and report/link a follow-up instead of
  silently expanding scope.
- Keep each stack layer independently deliverable. Stack only genuine
  dependencies; base independent work on the latest `origin/main`.
- Never merge, run `gh stack merge`, plain `--force` push or weaken
  ESLint/TypeScript/Jest/formatting/CI checks. Preserve human review/merge.
- When the repository exposes a pinned local Sonar entry point such as
  `pnpm sonar:local` (install with `pnpm sonar:local:install`), run its
  read-only offline preflight before publishing when available and authorized.
  Report preflight-ready, blocked or unavailable status honestly, distinguish
  advisory preflight from actual findings/gate, use documented fallbacks such
  as IDE Connected Mode when isolation is unavailable, never perform live
  submission without explicit authorization, and still verify exact-head
  CI/Sonar checks after publishing.

## Procedure

### 1. Refresh issue and coordination state

- Read the issue, comments and checklists (`gh issue view`). Search/open PRs
  and related issues (`gh pr list --search`, `gh issue list --search`) for
  existing attempts, active branches and file overlap.
- Verify the issue is not already implemented, blocked or superseded. Note
  dependencies and owner decisions. Update project status when available and
  authorized; if unavailable, note it in the handover.

### 2. Plan before editing

- Follow `.agents/workflows/plan.md` to inspect affected projects, existing
  tests, supporting workflows, risks and stack shape.
- Post the concise ordered plan as an issue comment (unless the user
  explicitly skips it or GitHub is unavailable; then include the pending
  comment in the handover).
- Reuse an existing issue-scoped branch/worktree/PR when it matches the
  scope; otherwise fetch `origin` and create `feat/<n>-<slug>` or
  `fix/<n>-<slug>` from the latest `origin/main` (or the parent branch head
  for a genuine stack dependency). Use `gh stack` for stacks.

### 3. Implement in minimal layers

- Inspect existing conventions/patterns first; generate Angular artifacts
  through Nx generators where applicable.
- Make focused changes with tests/documentation updates required by scope.
  Avoid unrelated refactors, placeholder code and edits to generated/build
  artifacts, secrets or unrelated lockfile changes.
- Preserve existing application code, infrastructure and
  `.github/workflows/` unless the issue explicitly includes them.

### 4. Validate each layer locally

- Follow `.agents/workflows/validate.md` for the actual affected scope and
  run applicable formatting, lint, test, build, E2E or Bicep checks.
- Fix failures at their root cause; record exact commands and results.
  Do not advance a broken layer or claim unchecked success.

### 5. Commit, push and open/update PRs

- Before publishing, run the repository's documented pinned local Sonar
  preflight (for this workspace `pnpm sonar:local`, installed with
  `pnpm sonar:local:install`) on the clean committed candidate when available
  and authorized; validate its canonical result with the released evaluator,
  record its advisory/blocked result and do not substitute it for exact-head CI
  or Sonar evidence. Never submit a live scan without explicit developer
  authorization. Only attribute Sonar reporting evidence from an actual
  successful scanner job when reporting is explicitly enabled.
- Commit with Conventional Commits (imperative, max 72 chars). Push with the
  stack tooling (`gh stack submit`/`push` or per-branch
  `--force-with-lease` after restacking), never plain force push.
- Open one issue-scoped PR per issue/layer with base/head identity, summary,
  stack dependency and position, `Refs #<n>` for intermediate work (use a
  closing reference only when the work reaches the default branch),
  verification commands/results, risks and remaining blockers.
- Keep issue/PR comments at meaningful milestones; update checklists only
  with verified evidence.

### 6. Converge the stack through CI

- For a planned stack, implement and locally validate all layers before
  blocking on remote CI; let already-open checks run asynchronously unless a
  failure blocks safe downstream work.
- When ready for convergence, snapshot each open PR's current head/base and
  attempt count. Validate exact candidates with blocking
  `gh pr checks <n> --watch --fail-fast` or
  `gh run watch <run-id> --exit-status`; diagnose failures with
  `gh run view <run-id> --job <job-id> --log-failed`.
- Remember existing workflows trigger on PRs targeting `main`; a child stack
  PR may have no remote checks until it targets `main` or the stack is merged. Report that state
  honestly instead of treating missing checks as success.
- Fix shared findings in the earliest owning layer, restack descendants and
  revalidate changed candidates using `.agents/workflows/resolve.md`.
  Respect the three-attempt-per-PR cap; stop and hand over with evidence when
  exhausted.

### 7. Update issue and hand over

- Post a consolidated issue comment with status, completed work/decisions,
  exact validation/CI evidence, PR links and head/base/stack/attempt state,
  plus blockers and next steps.
- Reconcile linked epic/checklists when applicable. Do not close the issue
  unless the changes are merged to the default branch and criteria are
  verified; leave review and merge to the owner.
- End with a concise summary of changes, verification and remaining work.
