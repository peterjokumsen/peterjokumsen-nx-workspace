---
name: validate
description: Resolve the applicable local Nx scope and run verification checks, reporting exact commands and results without mutating source by default.
argument-hint: '[scope] [--fix]'
---

# Validate Playbook

Determine the real affected/requested scope and run the applicable local
checks. Local validation is evidence for implementation, not a substitute for
remote merge readiness.

## Inputs

- Optional scope: paths, Nx project names, `--uncommitted`, or an explicit
  `--base <ref>`. If omitted, use uncommitted changes when present, otherwise
  compare against `origin/main` when available.
- Optional `--fix` (or explicit user request to format/fix): allows the
  documented formatter to write changes. Otherwise remain read-only with
  respect to source files.

If the scope is ambiguous or conflicts exist (for example, a path outside the
workspace or an invalid base), ask for clarification or report the invalid
argument instead of running a misleading partial check.

## Rules

- Read-only by default: do not format/write, edit issue/PR state, create
  branches/commits or push. Running checks that produce ignored cache/coverage
  output is acceptable; report if that is not possible.
- Never weaken ESLint/TypeScript/Jest/formatting checks or skip affected
  projects to get a green result. If a tool/dependency is unavailable, report
  the missing check and why instead of claiming success.
- Use `AGENTS.md` commands and preserve the existing CI contract. This
  workspace has no Nx Cloud configuration; do not require cloud access.
- For Bicep changes, use the installed Azure CLI Bicep commands if available;
  otherwise report the check as not run.

## Procedure

1. **Confirm repository state**
   - Inspect `git status --short`, current branch and HEAD; identify the
     intended base/scope. Do not modify tracked files.
2. **Resolve scope**
   - For affected work: `pnpm exec nx show projects --affected --base=<base>`
     (or `--uncommitted`) to list affected projects, then inspect relevant
     targets (`show project <name>`/`nx.json`/project configs).
   - For explicit paths/projects: map them to owning Nx projects and relevant
     targets; note any configuration/infrastructure/docs files outside Nx
     targets.
3. **Run applicable checks**
   - Formatting: `pnpm run format:check` (or targeted
     `pnpm exec prettier --check <files>` for a narrow scope) when available.
     Only with explicit fix authorization, use `pnpm run format` or targeted
     `prettier --write` and report the resulting file changes.
   - Affected lint/test: `pnpm exec nx affected -t lint test --base=<base> --parallel=5 --configuration=ci`
     for parity with CI when appropriate, or the explicit project targets.
   - Build when changes can affect compilation/bundling or the user requested
     it: `pnpm exec nx affected -t build --base=<base> --parallel=5`.
   - E2E only for relevant apps when configured and practical; otherwise note
     it was not run.
   - Docs/other-file checks: relevant Prettier check and MegaLinter
     (`pnpm run mega-lint`) where available; do not stall on unavailable
     network/tooling.
   - Bicep changes: `az bicep build --file .biceps/main.bicep` and
     `az bicep lint --file .biceps/main.bicep` when `az` is available.
4. **Report**
   - Summarize scope, exact commands run, exit status/outcomes, affected
     projects and failures with file paths/root errors.
   - List checks not run and why (missing dependencies/tools, out-of-scope
     E2E, etc.).
   - Explicitly state that local checks do not verify remote required checks
     (`Test & lint 🧪`, `MegaLinter` on the latest PR candidate) or authorize
     merge.
