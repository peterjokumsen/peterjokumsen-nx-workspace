---
name: resolve
description: Resolve authorized review or CI findings for a PR/issue with root-cause fixes, stack-wide revalidation and a bounded three-attempt cap.
argument-hint: '#PR|#issue'
---

# Resolve Playbook

Resolve authorized review or CI findings for a PR or issue candidate. Stay
within the three-attempt-per-PR remediation budget and stop with evidence when
blocked or exhausted. Never merge.

## Inputs

- Required: one PR or issue reference. For an issue, resolve its current open
  candidate PR; if multiple open PRs are ambiguous, ask or handle only the
  explicitly named layer.
- Invoking `/resolve` authorizes scoped remediation, local validation, commits,
  pushes/restacks and issue/PR handover updates for that candidate. It does not
  authorize merging, bypassing protection, weakening gates, modifying unrelated
  work or adding secrets/workflows/paid services.

## Existing tooling and fallback

Prefer any repository/session-provided CI remediation skill or helper tooling
when present. This repository currently ships no custom remediation shim, so
use the authenticated GitHub CLI fallback documented below and record attempts
in the issue/PR handover. Do not add AI keys, GitHub Apps, secrets or new
automation workflows to work around access limits.

## Rules

- Preserve existing required checks: on `main` they are `Test & lint 🧪` and
  `MegaLinter`; SonarCloud is not configured here (if an owner-configured Sonar
  check appears, it is authoritative). Missing/empty/skipped checks are never
  success.
- Workspace has no Nx Cloud configuration; do not rely on Cloud-only
  observation. Do not wait for human merges between stack layers.
- Fix root causes only. Never suppress lint rules, exclude files, reduce
  coverage/tests or change required workflows to get green.
- **Three-attempt cap:** count every remediation attempt per PR across commits
  and sessions. Check existing handover comments before starting. Record the
  attempt (candidate head SHA, failed check/finding, intended fix) in the issue
  or PR handover before pushing. A fourth attempt is forbidden; mechanical
  restack/rerun without code changes is not a new remediation attempt, but
  changing a fix counts.

## Procedure

1. **Refresh candidate state**
   - Inspect PR state, base/head SHAs, draft/mergeability, reviews and checks
     (`gh pr view <n> --json ...`, `gh pr checks <n>`). Stop if the PR is
     closed/merged; report stale branch or unknown candidate instead of fixing
     the wrong SHA.
   - Confirm the local worktree matches the candidate branch/head or use the
     appropriate worktree. Preserve unrelated uncommitted work.
2. **Collect actionable findings**
   - Gather review threads, failing required checks and linked issue acceptance
     criteria. Use blocking `gh pr checks <n> --watch --fail-fast` when waiting
     for current checks; use `gh run watch <run-id> --exit-status` or
     `gh run view <run-id> --job <job-id> --log-failed` for logs.
   - If checks have not registered, verify whether the PR targets a supported
     workflow branch (`main`); record unobserved remote checks honestly.
3. **Check and record the attempt budget**
   - Find the persisted attempt records in the issue/PR handover comments (or
     repository tooling if later added). If three remediation attempts are
     already recorded for this PR, stop and post/update the handover with
     evidence and next owner action.
   - Otherwise record the next attempt number and current head SHA.
4. **Fix at the earliest owning layer**
   - For shared stack findings, fix in the earliest parent/root layer that
     owns the cause, not by masking in a descendant. Keep changes scoped to the
     finding/issue; ask or open/link a follow-up for unrelated defects.
   - Follow `.agents/workflows/validate.md` and repository rules; add/update
     tests for behavior changes.
5. **Restack, validate, push and revalidate**
   - Commit conventionally. Use `gh stack sync`/`gh stack rebase` and
     `gh stack push`/`submit` to propagate parent fixes; never plain force
     push.
   - Revalidate the exact new candidate head/base (and invalidated descendants)
     with local checks and blocking remote checks. Discard stale findings tied
     to old SHAs.
6. **Hand over when blocked or complete**
   - Update the issue/PR with attempt count and remaining budget, current
     head/base SHAs, stack position, exact checks run and results, failed check
     links/key errors, completed fixes, blockers and next action.
   - If GitHub is unavailable/read-only, prepare the pending updates and state
     they were not published. Never claim unobserved checks passed or merge the
     PR.
